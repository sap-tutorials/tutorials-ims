import { useEffect, useState } from 'react';
import { Button } from '@ui5/webcomponents-react/Button';
import { Dialog } from '@ui5/webcomponents-react/Dialog';
import { Input } from '@ui5/webcomponents-react/Input';
import { Option } from '@ui5/webcomponents-react/Option';
import { Select } from '@ui5/webcomponents-react/Select';
import { Tag } from '@ui5/webcomponents-react/Tag';
import addIcon from '@ui5/webcomponents-icons/dist/add.js';
import {
  CONTENT_KINDS,
  HOMEPAGE_VERBS,
  type ContentKind,
  type HomepageVerb,
} from '@tutorials/homepage-layout';
import {
  isUsingOfflineSampleCatalog,
  listConceptSuggestions,
  searchCuratableContent,
  type ConceptSuggestion,
  type CuratableItem,
} from '../../lib/curation-client';

export interface CurationPickerDrawerProps {
  open: boolean;
  title?: string;
  existingKeys?: Set<string>;
  onSelect: (item: CuratableItem) => void;
  onClose: () => void;
}

export default function CurationPickerDrawer({
  open,
  title = 'Pick Content for Shelf',
  existingKeys,
  onSelect,
  onClose,
}: CurationPickerDrawerProps) {
  const [query, setQuery] = useState('');
  const [selectedKinds, setSelectedKinds] = useState<ContentKind[]>([]);
  const [conceptSlug, setConceptSlug] = useState('');
  const [verb, setVerb] = useState<HomepageVerb | ''>('');
  const [concepts, setConcepts] = useState<ConceptSuggestion[]>([]);
  const [results, setResults] = useState<CuratableItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [sessionAddedKeys, setSessionAddedKeys] = useState<Set<string>>(new Set());

  // Reset transient session-added guard when reopened
  useEffect(() => {
    if (!open) return;
    setSessionAddedKeys(new Set());
    let cancelled = false;
    listConceptSuggestions()
      .then((list) => {
        if (!cancelled) setConcepts(list);
      })
      .catch(() => {
        if (!cancelled) setConcepts([]);
      });
    return () => {
      cancelled = true;
    };
  }, [open]);

  // Debounced multi-corpus search
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLoading(true);

    const timer = setTimeout(() => {
      searchCuratableContent({
        query: query || undefined,
        kinds: selectedKinds.length > 0 ? selectedKinds : undefined,
        kgConceptSlug: conceptSlug || undefined,
        verb: verb || undefined,
        limit: 30,
      })
        .then((items) => {
          if (!cancelled) {
            setResults(items);
            setLoading(false);
          }
        })
        .catch(() => {
          if (!cancelled) {
            setResults([]);
            setLoading(false);
          }
        });
    }, query ? 150 : 0);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [open, query, selectedKinds, conceptSlug, verb]);

  if (!open) return null;

  const toggleKind = (kind: ContentKind) => {
    setSelectedKinds((prev) =>
      prev.includes(kind) ? prev.filter((k) => k !== kind) : [...prev, kind],
    );
  };

  const handleAdd = (item: CuratableItem) => {
    const key = `${item.kind}:${item.refSlugOrId}`;
    if (existingKeys?.has(key) || existingKeys?.has(item.href) || sessionAddedKeys.has(key)) {
      return;
    }
    setSessionAddedKeys((prev) => {
      const next = new Set(prev);
      next.add(key);
      return next;
    });
    onSelect(item);
  };

  return (
    <Dialog
      open={open}
      headerText={title}
      className="hp-curation-drawer"
      data-testid="curation-picker-drawer"
      onClose={onClose}
      footer={
        <div className="hp-dialog-footer">
          <span className="hp-pane-subtitle" data-testid="curation-result-count">
            {loading ? 'Searching…' : `${results.length} matching items`}
          </span>
          <Button design="Transparent" data-testid="btn-close-curation-picker" onClick={onClose}>
            Done
          </Button>
        </div>
      }
    >
      <div className="hp-curation-body">
        {isUsingOfflineSampleCatalog() && (
          <div className="hp-sample-catalog-banner" data-testid="offline-sample-catalog-banner">
            <Tag colorScheme="1">Sample Data</Tag>
            <span>Offline sample catalog (live CAP search connects in PR 4)</span>
          </div>
        )}

        <div className="hp-curation-filters">
          <div className="hp-field">
            <div className="hp-field__header">
              <span>Search Portal Corpus</span>
            </div>
            <Input
              value={query}
              placeholder="Search tutorials, missions, blogs, TechEd, concepts…"
              data-testid="curation-search-input"
              onInput={(e) => setQuery(e.target.value)}
            />
          </div>

          <div className="hp-curation-select-row">
            <div className="hp-field">
              <div className="hp-field__header">
                <span>KG Concept</span>
              </div>
              <Select
                data-testid="curation-concept-filter"
                onChange={(e) => {
                  const val = e.detail.selectedOption?.dataset.val ?? '';
                  setConceptSlug(val);
                }}
              >
                <Option data-val="" selected={conceptSlug === ''}>
                  All Concepts
                </Option>
                {concepts.map((c) => (
                  <Option key={c.slug} data-val={c.slug} selected={conceptSlug === c.slug}>
                    {c.title} ({c.slug})
                  </Option>
                ))}
              </Select>
            </div>

            <div className="hp-field">
              <div className="hp-field__header">
                <span>Verb Hub</span>
              </div>
              <Select
                data-testid="curation-verb-filter"
                onChange={(e) => {
                  const val = (e.detail.selectedOption?.dataset.val ?? '') as HomepageVerb | '';
                  setVerb(val);
                }}
              >
                <Option data-val="" selected={verb === ''}>
                  All Verbs
                </Option>
                {HOMEPAGE_VERBS.map((v) => (
                  <Option key={v} data-val={v} selected={verb === v}>
                    {v}
                  </Option>
                ))}
              </Select>
            </div>
          </div>

          <div className="hp-field">
            <div className="hp-field__header">
              <span>Content Kinds (10 corpora)</span>
              {selectedKinds.length > 0 && (
                <Button
                  design="Transparent"
                  data-testid="curation-kind-clear"
                  onClick={() => setSelectedKinds([])}
                >
                  All kinds
                </Button>
              )}
            </div>
            <div className="hp-chip-group" data-testid="curation-kind-chips">
              {CONTENT_KINDS.map((kind) => {
                const active = selectedKinds.includes(kind);
                return (
                  <button
                    key={kind}
                    type="button"
                    className={['hp-chip', active ? 'hp-chip--active' : '']
                      .filter(Boolean)
                      .join(' ')}
                    aria-pressed={active}
                    data-testid={`curation-kind-${kind}`}
                    onClick={() => toggleKind(kind)}
                  >
                    {kind}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        <ul className="hp-curation-results" data-testid="curation-results-list">
          {!loading && results.length === 0 ? (
            <li className="hp-curation-empty" data-testid="curation-empty-state">
              No portal items matched your filters. Try broadening the search or clearing kind filters.
            </li>
          ) : (
            results.map((item) => {
              const key = `${item.kind}:${item.refSlugOrId}`;
              const isPinned =
                Boolean(existingKeys?.has(key)) ||
                Boolean(existingKeys?.has(item.href)) ||
                sessionAddedKeys.has(key);

              return (
                <li
                  key={key}
                  className="hp-curation-item"
                  data-testid={`curation-result-${item.kind}-${item.refSlugOrId}`}
                >
                  <div className="hp-curation-item__info">
                    <div className="hp-curation-item__title-row">
                      <strong>{item.title}</strong>
                      <Tag colorScheme="6">{item.kind}</Tag>
                      {item.badge && <Tag colorScheme="8">{item.badge}</Tag>}
                    </div>
                    <p className="hp-curation-item__summary">{item.summary}</p>
                    <span className="hp-curation-item__meta">
                      <code>{item.href}</code>
                      {item.kgConceptSlugs.length > 0 && ` · KG: ${item.kgConceptSlugs.join(', ')}`}
                    </span>
                  </div>
                  <Button
                    icon={addIcon}
                    design={isPinned ? 'Transparent' : 'Emphasized'}
                    disabled={isPinned}
                    data-testid={`curation-add-${item.kind}-${item.refSlugOrId}`}
                    onClick={() => handleAdd(item)}
                  >
                    {isPinned ? 'Added' : 'Add to Shelf'}
                  </Button>
                </li>
              );
            })
          )}
        </ul>
      </div>
    </Dialog>
  );
}
