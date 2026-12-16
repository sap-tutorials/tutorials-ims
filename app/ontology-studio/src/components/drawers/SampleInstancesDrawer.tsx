import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Bar } from '@ui5/webcomponents-react/Bar';
import { BusyIndicator } from '@ui5/webcomponents-react/BusyIndicator';
import { Button } from '@ui5/webcomponents-react/Button';
import { Dialog } from '@ui5/webcomponents-react/Dialog';
import { Icon } from '@ui5/webcomponents-react/Icon';
import { Input } from '@ui5/webcomponents-react/Input';
import { MessageStrip } from '@ui5/webcomponents-react/MessageStrip';
import { Option } from '@ui5/webcomponents-react/Option';
import { Select } from '@ui5/webcomponents-react/Select';
import { Tag } from '@ui5/webcomponents-react/Tag';
import { Text } from '@ui5/webcomponents-react/Text';
import copyIcon from '@ui5/webcomponents-icons/dist/copy.js';
import refreshIcon from '@ui5/webcomponents-icons/dist/refresh.js';
import searchIcon from '@ui5/webcomponents-icons/dist/search.js';
import shieldIcon from '@ui5/webcomponents-icons/dist/shield.js';
import validateIcon from '@ui5/webcomponents-icons/dist/validate.js';
import { compactIri } from '@tutorials/ontology/constants.js';
import {
  fetchPreviewClassInstances,
  type ClassInstancePreview,
} from '../../api/ontology-api';
import {
  evaluateShaclConformance,
  parseGovernanceBadge,
  type InstanceConformanceResult,
  type ShaclConformanceSummary,
} from '../../lib/shacl-conformance';
import { useOntologyStore } from '../../store/useOntologyStore';

export interface SampleInstancesDrawerProps {
  open: boolean;
  classIri: string | null;
  onClose: () => void;
}

const KG_EXPLORE_SHORT_BY_TYPE: Record<string, string> = {
  tutorial: 't',
  concept: 'c',
  mission: 'm',
  group: 'g',
  product: 'p',
  category: 'k',
  tag: 'x',
  'learning-journey': 'lj',
  'blog-post': 'bp',
  'discovery-mission': 'dm',
  video: 'vd',
  'api-doc': 'ad',
  sample: 'sa',
  'help-doc': 'hd',
  'community-event': 'ce',
  'devtoberfest-session': 'dtf',
  'teched-session': 'tes',
  'teched-speaker': 'tsp',
  'teched-track': 'ttr',
};

function exploreUrlForInstanceIri(iri: string): string | null {
  const prefix = 'https://developers.sap.com/kg/';
  if (!iri || !iri.startsWith(prefix)) return null;
  const tail = iri.slice(prefix.length);
  const slash = tail.indexOf('/');
  if (slash <= 0 || slash === tail.length - 1) return null;
  const type = tail.slice(0, slash);
  const slug = tail.slice(slash + 1);
  const short = KG_EXPLORE_SHORT_BY_TYPE[type];
  if (!short || !slug) return null;
  return `/explore/?focus=${encodeURIComponent(`${short}:${slug}`)}`;
}

const LIMIT_OPTIONS = [10, 15, 25] as const;

export default function SampleInstancesDrawer({
  open,
  classIri,
  onClose,
}: SampleInstancesDrawerProps) {
  const activeSlug = useOntologyStore((s) => s.activeSlug);
  const classes = useOntologyStore((s) => s.classes);
  const prefixes = useOntologyStore((s) => s.prefixes);

  const [limit, setLimit] = useState<number>(15);
  const [searchQuery, setSearchQuery] = useState('');
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [preview, setPreview] = useState<ClassInstancePreview | null>(null);
  const [conformance, setConformance] = useState<ShaclConformanceSummary | null>(null);
  const [copiedIri, setCopiedIri] = useState<string | null>(null);

  const fetchSeqRef = useRef(0);
  const abortCtrlRef = useRef<AbortController | null>(null);

  const classInfo = useMemo(
    () => (classIri ? classes.find((c) => c.iri === classIri) || null : null),
    [classes, classIri]
  );

  const classCurie = classInfo?.curie || (classIri ? compactIri(classIri, prefixes) : '');

  const loadInstances = useCallback(async () => {
    if (!open || !classIri) return;
    abortCtrlRef.current?.abort();
    const ctrl = new AbortController();
    abortCtrlRef.current = ctrl;
    const seq = ++fetchSeqRef.current;

    setLoading(true);
    setErrorMsg(null);
    setConformance(null);
    try {
      const data = await fetchPreviewClassInstances(activeSlug, classIri, limit, ctrl.signal);
      if (seq !== fetchSeqRef.current || ctrl.signal.aborted) return;
      setPreview(data);
    } catch (err) {
      if (seq !== fetchSeqRef.current || ctrl.signal.aborted) return;
      if (err instanceof DOMException && err.name === 'AbortError') return;
      setPreview(null);
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      if (seq === fetchSeqRef.current && !ctrl.signal.aborted) {
        setLoading(false);
      }
    }
  }, [open, activeSlug, classIri, limit]);

  // Reset search text ONLY when drawer opens or target class changes (never when limit changes)
  useEffect(() => {
    if (open) {
      setSearchQuery('');
    }
  }, [open, classIri]);

  useEffect(() => {
    if (open && classIri) {
      void loadInstances();
    } else if (!open) {
      abortCtrlRef.current?.abort();
      setConformance(null);
    }
    return () => {
      abortCtrlRef.current?.abort();
    };
  }, [open, classIri, loadInstances]);

  const filteredItems = useMemo(() => {
    const items = preview?.items || [];
    const q = searchQuery.trim().toLowerCase();
    if (!q) return items;
    return items.filter(
      (it) =>
        it.label.toLowerCase().includes(q) ||
        it.slug.toLowerCase().includes(q) ||
        it.iri.toLowerCase().includes(q) ||
        (it.altLabels || []).some((al) => al.toLowerCase().includes(q))
    );
  }, [preview, searchQuery]);

  const conformanceByIri = useMemo(() => {
    if (!conformance) return new Map<string, InstanceConformanceResult>();
    return new Map(conformance.results.map((r) => [r.iri, r]));
  }, [conformance]);

  const handleRunConformance = () => {
    if (!classIri || !preview) return;
    const summary = evaluateShaclConformance({
      classIri,
      items: preview.items,
      classes,
    });
    setConformance(summary);
  };

  const handleCopyIri = async (iri: string) => {
    try {
      await navigator.clipboard?.writeText(iri);
      setCopiedIri(iri);
      window.setTimeout(() => {
        setCopiedIri((cur) => (cur === iri ? null : cur));
      }, 1500);
    } catch {
      // Ignore clipboard failure
    }
  };

  const sourceMeta =
    preview?.source === 'hana-kge'
      ? { label: 'HANA Cloud KGE', design: 'Positive' as const, colorScheme: '8' }
      : { label: 'CDS Local Fallback', design: 'Information' as const, colorScheme: '6' };

  const renderConformanceBanner = () => {
    if (!conformance) return null;
    if (conformance.totalConstraints === 0) {
      return (
        <MessageStrip design="Information" hideCloseButton>
          No SHACL property constraints (minCount, maxCount, pattern, or sh:in) are declared on{' '}
          {classCurie} or its superclasses.
        </MessageStrip>
      );
    }
    if (conformance.violationInstanceCount > 0) {
      return (
        <MessageStrip design="Negative" hideCloseButton>
          <strong>
            {conformance.violationInstanceCount} of {conformance.totalInstances} instances have
            SHACL violations
          </strong>{' '}
          ({conformance.fullyVerifiedCount} verified, {conformance.partialVerifiedCount} partially
          checked against {conformance.totalConstraints} effective constraint
          {conformance.totalConstraints === 1 ? '' : 's'}).
          {conformance.notProjectedPaths.length > 0 && (
            <> Not projected in preview: {conformance.notProjectedPaths.join(', ')}.</>
          )}
        </MessageStrip>
      );
    }
    if (conformance.unverifiableCount === conformance.totalInstances) {
      return (
        <MessageStrip design="Information" hideCloseButton>
          <strong>Not verifiable from preview payload</strong> — none of the{' '}
          {conformance.totalConstraints} effective SHACL constraint
          {conformance.totalConstraints === 1 ? '' : 's'} are projected in lightweight previews (
          {conformance.notProjectedPaths.join(', ')}).
        </MessageStrip>
      );
    }
    if (conformance.partialVerifiedCount > 0 || conformance.unverifiableCount > 0) {
      return (
        <MessageStrip design="Information" hideCloseButton>
          <strong>
            {conformance.fullyVerifiedCount} verified, {conformance.partialVerifiedCount} partially
            checked
          </strong>{' '}
          of {conformance.totalInstances} instances (0 violations on projected properties). Not
          projected in preview: {conformance.notProjectedPaths.join(', ')}.
        </MessageStrip>
      );
    }
    return (
      <MessageStrip design="Positive" hideCloseButton>
        <strong>
          {conformance.fullyVerifiedCount} / {conformance.totalInstances} instances verified
          conformant
        </strong>{' '}
        against all {conformance.totalConstraints} effective SHACL constraint
        {conformance.totalConstraints === 1 ? '' : 's'}.
      </MessageStrip>
    );
  };

  return (
    <Dialog
      open={open}
      headerText={`Live Sample Instances — ${classCurie || 'Class'}`}
      className="studio-drawer-dialog sample-instances-dialog"
      onClose={onClose}
      footer={
        <Bar
          design="Footer"
          endContent={
            <Button design="Emphasized" onClick={onClose}>
              Close
            </Button>
          }
        />
      }
    >
      <div className="drawer-body" data-testid="sample-instances-drawer">
        {/* Controls Toolbar */}
        <div className="drawer-toolbar">
          <div className="drawer-toolbar-left">
            <Input
              className="drawer-search-input"
              icon={<Icon name={searchIcon} />}
              placeholder="Filter by label, slug, IRI, or altLabel…"
              value={searchQuery}
              aria-label="Filter sample instances"
              onInput={(e) => setSearchQuery(e.target.value)}
            />

            <label className="drawer-limit-field">
              <span className="toolbar-label">Limit</span>
              <Select
                aria-label="Sample instance limit"
                data-testid="sample-limit-select"
                onChange={(e) => {
                  const next = Number.parseInt(
                    e.detail.selectedOption?.dataset.limit || '15',
                    10
                  );
                  if (Number.isFinite(next)) setLimit(next);
                }}
              >
                {LIMIT_OPTIONS.map((opt) => (
                  <Option key={opt} data-limit={String(opt)} selected={opt === limit}>
                    {opt}
                  </Option>
                ))}
              </Select>
            </label>

            <Button
              design="Default"
              icon={refreshIcon}
              disabled={loading}
              onClick={() => void loadInstances()}
            >
              Refresh
            </Button>
          </div>

          <Button
            design="Emphasized"
            icon={validateIcon}
            disabled={loading || !preview || preview.items.length === 0}
            onClick={handleRunConformance}
            data-testid="run-shacl-conformance-btn"
          >
            Run SHACL Conformance Check
          </Button>
        </div>

        {/* Source & Count Strip */}
        {preview && !loading && (
          <div className="drawer-meta-strip">
            <Tag
              design={sourceMeta.design}
              colorScheme={sourceMeta.colorScheme}
              data-testid="sample-source-pill"
            >
              {sourceMeta.label}
            </Tag>
            <Tag design="Neutral" colorScheme="10" data-testid="sample-count-pill">
              {filteredItems.length === preview.totalReturned
                ? `${preview.totalReturned} instance${preview.totalReturned === 1 ? '' : 's'}`
                : `${filteredItems.length} of ${preview.totalReturned} shown`}
            </Tag>
            {classInfo?.label && (
              <span className="drawer-meta-class">
                Class: <strong>{classInfo.label}</strong> ({classCurie})
              </span>
            )}
          </div>
        )}

        {/* SHACL Conformance Summary Bar */}
        {conformance && (
          <div className="conformance-summary" data-testid="shacl-conformance-summary">
            {renderConformanceBanner()}
          </div>
        )}

        {/* Loading / Error / Empty / Results */}
        {loading ? (
          <div className="drawer-loading-box">
            <BusyIndicator active size="M" text={`Querying live ${classCurie} instances…`} />
          </div>
        ) : errorMsg ? (
          <div className="drawer-error-box" data-testid="sample-instances-error">
            <MessageStrip design="Negative" hideCloseButton>
              Failed to fetch sample instances: {errorMsg}
            </MessageStrip>
            <Button design="Default" icon={refreshIcon} onClick={() => void loadInstances()}>
              Retry
            </Button>
          </div>
        ) : !preview || filteredItems.length === 0 ? (
          <div className="drawer-empty-box" data-testid="sample-instances-empty">
            <Text>
              {preview && preview.totalReturned > 0
                ? `No instances match "${searchQuery}".`
                : `No sample instances returned for ${classCurie}. Abstract classes or unpopulated local tables may have zero rows.`}
            </Text>
          </div>
        ) : (
          <div className="sample-instance-list" role="list" aria-label="Sample Instances">
            {filteredItems.map((item) => {
              const badge = parseGovernanceBadge(item.governanceBadge);
              const instConf = conformanceByIri.get(item.iri);
              const violations = instConf
                ? instConf.checks.flatMap((c) => c.violations)
                : [];
              const notProjected = instConf
                ? instConf.checks
                    .filter((c) => c.status === 'not-projected')
                    .map((c) => c.pathCurie)
                : [];

              return (
                <div
                  key={item.iri}
                  role="listitem"
                  className="sample-instance-card"
                  data-testid={`sample-instance-${item.slug}`}
                >
                  <div className="sample-instance-top">
                    <div className="sample-instance-title">
                      <span className="sample-instance-label">{item.label}</span>
                      <code className="sample-instance-slug">{item.slug}</code>
                    </div>

                    <div className="sample-instance-status">
                      {instConf && (
                        <Tag
                          design={
                            instConf.status === 'violation'
                              ? 'Negative'
                              : instConf.status === 'unverifiable'
                                ? 'Neutral'
                                : instConf.status === 'partial'
                                  ? 'Information'
                                  : 'Positive'
                          }
                          data-testid={`conformance-tag-${item.slug}`}
                        >
                          {instConf.status === 'violation'
                            ? `Violation (${instConf.violationCount})`
                            : instConf.status === 'unverifiable'
                              ? 'Not Verifiable in Preview'
                              : instConf.status === 'partial'
                                ? `Partial (${instConf.checkedCount} verified, ${instConf.notProjectedCount} unprojected)`
                                : 'Verified Conforming'}
                        </Tag>
                      )}
                    </div>
                  </div>

                  <div className="sample-instance-iri-row">
                    <code className="sample-instance-iri" title={item.iri}>
                      {item.iri}
                    </code>
                    {exploreUrlForInstanceIri(item.iri) && (
                      <a
                        className="sample-instance-explore-link"
                        href={exploreUrlForInstanceIri(item.iri)!}
                        data-testid={`explore-instance-${item.slug}`}
                      >
                        Explore in Graph →
                      </a>
                    )}
                    <Button
                      design="Transparent"
                      icon={copyIcon}
                      tooltip="Copy instance IRI"
                      aria-label={`Copy IRI for ${item.slug}`}
                      onClick={() => void handleCopyIri(item.iri)}
                    >
                      {copiedIri === item.iri ? 'Copied' : ''}
                    </Button>
                  </div>

                  {/* #3480 kg:altLabel synonyms / abbreviations */}
                  {item.altLabels && item.altLabels.length > 0 && (
                    <div className="sample-alt-labels" aria-label="Alternative labels">
                      <span className="sample-sub-label">kg:altLabel</span>
                      {item.altLabels.map((alt) => (
                        <span key={alt} className="sample-alt-chip">
                          {alt}
                        </span>
                      ))}
                    </div>
                  )}

                  {/* Admin-only SAP Naming Center Governance Badge (#3384 / #3480) */}
                  {badge && (
                    <div
                      className="governance-badge-box"
                      data-testid={`governance-badge-${item.slug}`}
                    >
                      <div className="governance-badge-header">
                        <Icon name={shieldIcon} />
                        <span>SAP Naming Center Governance (Admin)</span>
                        {badge.status && (
                          <Tag
                            design={
                              badge.status.toLowerCase() === 'approved'
                                ? 'Positive'
                                : 'Information'
                            }
                          >
                            {badge.status}
                          </Tag>
                        )}
                      </div>
                      <div className="governance-badge-grid">
                        {badge.requestId && (
                          <span>
                            <strong>Request ID:</strong> <code>{badge.requestId}</code>
                          </span>
                        )}
                        {badge.nameType && (
                          <span>
                            <strong>Name Type:</strong> {badge.nameType}
                          </span>
                        )}
                        {badge.productCategory && (
                          <span>
                            <strong>Category:</strong> {badge.productCategory}
                          </span>
                        )}
                        {badge.approvedAbbreviation && (
                          <span>
                            <strong>Abbreviation:</strong>{' '}
                            <code>{badge.approvedAbbreviation}</code>
                          </span>
                        )}
                      </div>
                    </div>
                  )}

                  {/* Per-instance SHACL Conformance details */}
                  {violations.length > 0 && (
                    <div className="conformance-violations" data-testid={`violations-${item.slug}`}>
                      {violations.map((v, idx) => (
                        <div key={idx} className="conformance-violation-line">
                          • {v}
                        </div>
                      ))}
                    </div>
                  )}

                  {instConf && notProjected.length > 0 && violations.length === 0 && (
                    <div className="conformance-not-projected">
                      Not projected in preview: {notProjected.join(', ')}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </Dialog>
  );
}
