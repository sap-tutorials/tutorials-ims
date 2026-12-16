import { useCallback, useEffect, useMemo, useState } from 'react';
import { Button } from '@ui5/webcomponents-react/Button';
import { Input } from '@ui5/webcomponents-react/Input';
import { Option } from '@ui5/webcomponents-react/Option';
import { Select } from '@ui5/webcomponents-react/Select';
import { Tag } from '@ui5/webcomponents-react/Tag';
import addIcon from '@ui5/webcomponents-icons/dist/add.js';
import deleteIcon from '@ui5/webcomponents-icons/dist/delete.js';
import editIcon from '@ui5/webcomponents-icons/dist/edit.js';
import refreshIcon from '@ui5/webcomponents-icons/dist/refresh.js';
import arrowDownIcon from '@ui5/webcomponents-icons/dist/slim-arrow-down.js';
import arrowUpIcon from '@ui5/webcomponents-icons/dist/slim-arrow-up.js';
import {
  CONTENT_KINDS,
  DYNAMIC_FALLBACK_MODES,
  DYNAMIC_SORT_BY,
  EXPERIENCE_LEVELS,
  HOMEPAGE_VERBS,
  resolveCardDisplay,
  type ContentKind,
  type CustomShelfSection,
  type DynamicFallbackMode,
  type DynamicShelfRule,
  type DynamicSortBy,
  type ExperienceLevel,
  type HomepageVerb,
  type ResolvedCardData,
} from '@tutorials/homepage-layout';
import {
  curatableItemToResolvedCard,
  isUsingOfflineSampleCatalog,
  listConceptSuggestions,
  previewDynamicShelf,
  type ConceptSuggestion,
  type CuratableItem,
  type DynamicShelfPreviewResult,
} from '../../lib/curation-client';
import { MAX_FALLBACK_SLOTS, useEditorStore } from '../../store/useEditorStore';
import CurationPickerDrawer from './CurationPickerDrawer';

export const DEFAULT_DYNAMIC_SHELF_RULE: DynamicShelfRule = Object.freeze({
  contentTypes: ['tutorial', 'mission'] as ContentKind[],
  kgConceptSlugs: [] as string[],
  tags: [] as string[],
  sortBy: 'pagerank' as DynamicSortBy,
  maxAgeDays: 730,
  limit: 6,
  fallbackMode: 'relax_freshness' as DynamicFallbackMode,
  fallbackItems: [],
});

export interface DynamicRuleBuilderProps {
  section: CustomShelfSection;
}

export default function DynamicRuleBuilder({ section }: DynamicRuleBuilderProps) {
  const updateSection = useEditorStore((s) => s.updateSection);
  const addPinnedSlot = useEditorStore((s) => s.addPinnedSlot);
  const removePinnedSlot = useEditorStore((s) => s.removePinnedSlot);
  const reorderShelfSlots = useEditorStore((s) => s.reorderShelfSlots);
  const selectSlot = useEditorStore((s) => s.selectSlot);
  const setDynamicShelfPreview = useEditorStore((s) => s.setDynamicShelfPreview);
  const clearDynamicShelfPreview = useEditorStore((s) => s.clearDynamicShelfPreview);
  const previewContextOverrides = useEditorStore((s) => s.previewContextOverrides);

  const rule: DynamicShelfRule = useMemo(
    () =>
      section.dynamicRule ?? {
        ...DEFAULT_DYNAMIC_SHELF_RULE,
        contentTypes: [...DEFAULT_DYNAMIC_SHELF_RULE.contentTypes],
        kgConceptSlugs: [],
        tags: [],
        fallbackItems: [],
      },
    [section.dynamicRule],
  );

  const [conceptDraft, setConceptDraft] = useState('');
  const [tagDraft, setTagDraft] = useState('');
  const [communityDraft, setCommunityDraft] = useState(
    rule.kgCommunityId !== undefined ? String(rule.kgCommunityId) : '',
  );
  const [maxAgeDraft, setMaxAgeDraft] = useState(String(rule.maxAgeDays));
  const [limitDraft, setLimitDraft] = useState(String(rule.limit));
  const [conceptSuggestions, setConceptSuggestions] = useState<ConceptSuggestion[]>([]);
  const [previewState, setPreviewState] = useState<{
    loading: boolean;
    result: DynamicShelfPreviewResult | null;
    error: string | null;
  }>({ loading: false, result: null, error: null });
  const [refreshTick, setRefreshTick] = useState(0);
  const [fallbackPickerOpen, setFallbackPickerOpen] = useState(false);

  // Sync local numeric drafts when store values change externally (e.g. Undo/Redo)
  useEffect(() => {
    setCommunityDraft(rule.kgCommunityId !== undefined ? String(rule.kgCommunityId) : '');
  }, [rule.kgCommunityId]);

  useEffect(() => {
    setMaxAgeDraft(String(rule.maxAgeDays));
  }, [rule.maxAgeDays]);

  useEffect(() => {
    setLimitDraft(String(rule.limit));
  }, [rule.limit]);

  const resolvedCardsMap =
    (previewContextOverrides?.resolvedCardsMap as Record<string, ResolvedCardData> | undefined) ??
    undefined;

  const updateRule = useCallback(
    (updater: (current: DynamicShelfRule) => DynamicShelfRule, coalesceKey?: string) => {
      updateSection<CustomShelfSection>(
        section.id,
        (sec) => {
          if (sec.type !== 'custom-shelf') return sec;
          const base = sec.dynamicRule ?? {
            ...DEFAULT_DYNAMIC_SHELF_RULE,
            contentTypes: [...DEFAULT_DYNAMIC_SHELF_RULE.contentTypes],
            kgConceptSlugs: [],
            tags: [],
            fallbackItems: [],
          };
          const nextRule = updater(base);
          if (nextRule === base) return sec;
          return { ...sec, dynamicRule: nextRule };
        },
        coalesceKey ? { coalesceKey } : undefined,
      );
    },
    [section.id, updateSection],
  );

  // Load KG concept suggestions
  useEffect(() => {
    let cancelled = false;
    listConceptSuggestions(conceptDraft)
      .then((list) => {
        if (!cancelled) setConceptSuggestions(list);
      })
      .catch(() => {
        if (!cancelled) setConceptSuggestions([]);
      });
    return () => {
      cancelled = true;
    };
  }, [conceptDraft]);

  // Live debounced dynamic KG query preview -> updates panel + canvas store immediately.
  // Exclude `fallbackItems` from query signature so editing fallback cards never wastes a KG query.
  const { fallbackItems: _ignoredFallbacks, ...queryOnlyRule } = rule;
  const ruleSignature = JSON.stringify(queryOnlyRule);
  useEffect(() => {
    let cancelled = false;
    setPreviewState((prev) => ({ ...prev, loading: true, error: null }));

    const timer = setTimeout(() => {
      previewDynamicShelf(rule)
        .then((res) => {
          if (cancelled) return;
          setPreviewState({ loading: false, result: res, error: null });
          setDynamicShelfPreview(section.id, res.items);
        })
        .catch((err) => {
          if (cancelled) return;
          setPreviewState({
            loading: false,
            result: null,
            error: err instanceof Error ? err.message : 'Preview query failed',
          });
          // Clear preview cache on transport/adapter failure rather than writing [] (0 hits),
          // so a transient preview error never triggers a false blocking EMPTY_DYNAMIC_SHELF error.
          clearDynamicShelfPreview(section.id);
        });
    }, 180);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [section.id, ruleSignature, refreshTick, setDynamicShelfPreview, clearDynamicShelfPreview]);

  const addConceptSlug = (rawSlug: string) => {
    const slug = rawSlug.trim().toLowerCase();
    if (!slug) return;
    if (rule.kgConceptSlugs.length >= 10 || rule.kgConceptSlugs.includes(slug)) {
      setConceptDraft('');
      return;
    }
    updateRule((r) => ({ ...r, kgConceptSlugs: [...r.kgConceptSlugs, slug] }));
    setConceptDraft('');
  };

  const removeConceptSlug = (slug: string) => {
    updateRule((r) => ({
      ...r,
      kgConceptSlugs: r.kgConceptSlugs.filter((c) => c !== slug),
    }));
  };

  const addTag = (rawTag: string) => {
    const tag = rawTag.trim().toLowerCase();
    if (!tag) return;
    if (rule.tags.length >= 10 || rule.tags.includes(tag)) {
      setTagDraft('');
      return;
    }
    updateRule((r) => ({ ...r, tags: [...r.tags, tag] }));
    setTagDraft('');
  };

  const removeTag = (tag: string) => {
    updateRule((r) => ({ ...r, tags: r.tags.filter((t) => t !== tag) }));
  };

  const toggleContentType = (kind: ContentKind) => {
    const isActive = rule.contentTypes.includes(kind);
    // Enforce min-1 required contentTypes invariant
    if (isActive && rule.contentTypes.length <= 1) {
      return;
    }
    updateRule((r) => ({
      ...r,
      contentTypes: isActive
        ? r.contentTypes.filter((k) => k !== kind)
        : [...r.contentTypes, kind],
    }));
  };

  const handleAddFallbackItem = (item: CuratableItem) => {
    addPinnedSlot(
      section.id,
      {
        kind: item.kind,
        refSlugOrId: item.refSlugOrId,
        customUrl: item.href,
        requiresLogin: Boolean(item.requiresLogin),
        overrides: {},
      },
      'fallback',
      curatableItemToResolvedCard(item),
      { selectAfterAdd: false },
    );
  };

  const existingFallbackKeys = useMemo(
    () => new Set(rule.fallbackItems.map((s) => `${s.kind}:${s.refSlugOrId}`)),
    [rule.fallbackItems],
  );

  const showFallbackNotice = Boolean(
    previewState.result &&
      (previewState.result.usedFallback ||
        (previewState.result.totalMatched === 0 && rule.fallbackItems.length > 0)),
  );

  return (
    <div className="hp-dynamic-builder" data-testid="dynamic-rule-builder">
      <fieldset className="hp-fieldset">
        <legend className="hp-fieldset__legend">Knowledge Graph Concepts (max 10)</legend>
        <div className="hp-inline-input-row">
          <Input
            value={conceptDraft}
            placeholder="e.g. sap-cap, sap-joule"
            disabled={rule.kgConceptSlugs.length >= 10}
            data-testid="dynamic-concept-input"
            onInput={(e) => setConceptDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                addConceptSlug(conceptDraft);
              }
            }}
          />
          <Button
            icon={addIcon}
            design="Default"
            disabled={!conceptDraft.trim() || rule.kgConceptSlugs.length >= 10}
            data-testid="dynamic-concept-add"
            onClick={() => addConceptSlug(conceptDraft)}
          >
            Add
          </Button>
        </div>

        {rule.kgConceptSlugs.length > 0 && (
          <div className="hp-chip-group" data-testid="dynamic-active-concepts">
            {rule.kgConceptSlugs.map((slug) => (
              <button
                key={slug}
                type="button"
                className="hp-chip hp-chip--active"
                data-testid={`dynamic-concept-chip-${slug}`}
                title="Click to remove concept"
                onClick={() => removeConceptSlug(slug)}
              >
                {slug} ×
              </button>
            ))}
          </div>
        )}

        {conceptSuggestions.length > 0 && rule.kgConceptSlugs.length < 10 && (
          <div className="hp-suggestion-row" data-testid="dynamic-concept-suggestions">
            {conceptSuggestions
              .filter((c) => !rule.kgConceptSlugs.includes(c.slug))
              .slice(0, 6)
              .map((c) => (
                <button
                  key={c.slug}
                  type="button"
                  className="hp-chip hp-chip--suggestion"
                  data-testid={`dynamic-concept-suggest-${c.slug}`}
                  onClick={() => addConceptSlug(c.slug)}
                >
                  + {c.slug}
                </button>
              ))}
          </div>
        )}

        <div className="hp-field">
          <div className="hp-field__header">
            <span>KG Louvain Community ID (Optional)</span>
          </div>
          <Input
            type="Number"
            value={communityDraft}
            placeholder="e.g. 101"
            data-testid="input-dynamic-community-id"
            onInput={(e) => {
              const raw = e.target.value;
              setCommunityDraft(raw);
              const trimmed = raw.trim();
              if (!trimmed) {
                updateRule(
                  (r) => {
                    if (r.kgCommunityId === undefined) return r;
                    const next = { ...r };
                    delete next.kgCommunityId;
                    return next;
                  },
                  `rule:${section.id}:kgCommunityId`,
                );
                return;
              }
              const parsed = Number.parseInt(trimmed, 10);
              if (!Number.isNaN(parsed) && parsed >= 0) {
                updateRule(
                  (r) => (r.kgCommunityId === parsed ? r : { ...r, kgCommunityId: parsed }),
                  `rule:${section.id}:kgCommunityId`,
                );
              }
            }}
            onBlur={() => {
              setCommunityDraft(
                rule.kgCommunityId !== undefined ? String(rule.kgCommunityId) : '',
              );
            }}
          />
        </div>
      </fieldset>

      <fieldset className="hp-fieldset">
        <legend className="hp-fieldset__legend">Content Types (min 1 required)</legend>
        <div className="hp-chip-group" data-testid="dynamic-content-types">
          {CONTENT_KINDS.map((kind) => {
            const active = rule.contentTypes.includes(kind);
            const lockedLast = active && rule.contentTypes.length <= 1;
            return (
              <button
                key={kind}
                type="button"
                className={['hp-chip', active ? 'hp-chip--active' : ''].filter(Boolean).join(' ')}
                aria-pressed={active}
                disabled={lockedLast}
                title={lockedLast ? 'At least 1 content type is required' : undefined}
                data-testid={`dynamic-kind-${kind}`}
                onClick={() => toggleContentType(kind)}
              >
                {kind}
              </button>
            );
          })}
        </div>
      </fieldset>

      <fieldset className="hp-fieldset">
        <legend className="hp-fieldset__legend">Filters & Ranking</legend>

        <div className="hp-field">
          <div className="hp-field__header">
            <span>Tags (max 10)</span>
            <span className="hp-field__counter">{rule.tags.length}/10</span>
          </div>
          <div className="hp-inline-input-row">
            <Input
              value={tagDraft}
              placeholder="e.g. cap, ai-agents"
              disabled={rule.tags.length >= 10}
              data-testid="dynamic-tag-input"
              onInput={(e) => setTagDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  addTag(tagDraft);
                }
              }}
            />
            <Button
              icon={addIcon}
              design="Default"
              disabled={!tagDraft.trim() || rule.tags.length >= 10}
              data-testid="dynamic-tag-add"
              onClick={() => addTag(tagDraft)}
            >
              Add
            </Button>
          </div>
          {rule.tags.length > 0 && (
            <div className="hp-chip-group" data-testid="dynamic-active-tags">
              {rule.tags.map((tag) => (
                <button
                  key={tag}
                  type="button"
                  className="hp-chip hp-chip--active"
                  data-testid={`dynamic-tag-chip-${tag}`}
                  onClick={() => removeTag(tag)}
                >
                  #{tag} ×
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="hp-field">
          <div className="hp-field__header">
            <span>Verb Filter</span>
          </div>
          <Select
            data-testid="select-dynamic-verb"
            onChange={(e) => {
              const raw = e.detail.selectedOption?.dataset.val ?? '';
              updateRule((r) => {
                const next = { ...r };
                if (!raw) {
                  delete next.verb;
                } else {
                  next.verb = raw as HomepageVerb;
                }
                return next;
              });
            }}
          >
            <Option data-val="" selected={!rule.verb}>
              Any Verb
            </Option>
            {HOMEPAGE_VERBS.map((v) => (
              <Option key={v} data-val={v} selected={rule.verb === v}>
                {v}
              </Option>
            ))}
          </Select>
        </div>

        <div className="hp-field">
          <div className="hp-field__header">
            <span>Experience Level</span>
          </div>
          <Select
            data-testid="select-dynamic-level"
            onChange={(e) => {
              const raw = e.detail.selectedOption?.dataset.val ?? '';
              updateRule((r) => {
                const next = { ...r };
                if (!raw) {
                  delete next.experienceLevel;
                } else {
                  next.experienceLevel = raw as ExperienceLevel;
                }
                return next;
              });
            }}
          >
            <Option data-val="" selected={!rule.experienceLevel}>
              Any Level
            </Option>
            {EXPERIENCE_LEVELS.map((lvl) => (
              <Option key={lvl} data-val={lvl} selected={rule.experienceLevel === lvl}>
                {lvl}
              </Option>
            ))}
          </Select>
        </div>

        <div className="hp-field">
          <div className="hp-field__header">
            <span>Sort Ranking</span>
          </div>
          <Select
            data-testid="select-dynamic-sort"
            onChange={(e) => {
              const next = e.detail.selectedOption?.dataset.val as DynamicSortBy | undefined;
              if (!next) return;
              updateRule((r) => ({ ...r, sortBy: next }));
            }}
          >
            {DYNAMIC_SORT_BY.map((sort) => (
              <Option key={sort} data-val={sort} selected={rule.sortBy === sort}>
                {sort}
              </Option>
            ))}
          </Select>
        </div>

        <div className="hp-two-col">
          <div className="hp-field">
            <div className="hp-field__header">
              <span>Max Age (days)</span>
              <span className="hp-field__counter">0–1825</span>
            </div>
            <Input
              type="Number"
              value={maxAgeDraft}
              data-testid="input-dynamic-max-age"
              onInput={(e) => {
                const raw = e.target.value;
                setMaxAgeDraft(raw);
                const parsed = Number.parseInt(raw.trim(), 10);
                if (Number.isNaN(parsed)) return;
                const clamped = Math.max(0, Math.min(1825, parsed));
                updateRule(
                  (r) => (r.maxAgeDays === clamped ? r : { ...r, maxAgeDays: clamped }),
                  `rule:${section.id}:maxAgeDays`,
                );
              }}
              onBlur={() => setMaxAgeDraft(String(rule.maxAgeDays))}
            />
          </div>

          <div className="hp-field">
            <div className="hp-field__header">
              <span>Max Items</span>
              <span className="hp-field__counter">1–12</span>
            </div>
            <Input
              type="Number"
              value={limitDraft}
              data-testid="input-dynamic-limit"
              onInput={(e) => {
                const raw = e.target.value;
                setLimitDraft(raw);
                const parsed = Number.parseInt(raw.trim(), 10);
                if (Number.isNaN(parsed)) return;
                const clamped = Math.max(1, Math.min(12, parsed));
                updateRule(
                  (r) => (r.limit === clamped ? r : { ...r, limit: clamped }),
                  `rule:${section.id}:limit`,
                );
              }}
              onBlur={() => setLimitDraft(String(rule.limit))}
            />
          </div>
        </div>
      </fieldset>

      <fieldset className="hp-fieldset">
        <legend className="hp-fieldset__legend">Zero-Result Fallback Strategy</legend>

        <div className="hp-field">
          <div className="hp-field__header">
            <span>Fallback Mode</span>
          </div>
          <Select
            data-testid="select-dynamic-fallback-mode"
            onChange={(e) => {
              const next = e.detail.selectedOption?.dataset.val as DynamicFallbackMode | undefined;
              if (!next) return;
              updateRule((r) => ({ ...r, fallbackMode: next }));
            }}
          >
            {DYNAMIC_FALLBACK_MODES.map((m) => (
              <Option key={m} data-val={m} selected={rule.fallbackMode === m}>
                {m}
              </Option>
            ))}
          </Select>
        </div>

        <div className="hp-field">
          <div className="hp-field__header">
            <span>Pinned Fallback Cards</span>
            <span className="hp-field__counter">
              {rule.fallbackItems.length}/{MAX_FALLBACK_SLOTS}
            </span>
          </div>

          {rule.fallbackItems.length > 0 && (
            <ul className="hp-slot-mini-list" data-testid="dynamic-fallback-list">
              {rule.fallbackItems.map((slot, idx) => {
                const display = resolveCardDisplay(slot, resolvedCardsMap);
                return (
                  <li
                    key={slot.slotId}
                    className="hp-slot-mini-row"
                    data-testid={`fallback-slot-${slot.slotId}`}
                  >
                    <span className="hp-slot-mini-row__title">{display.title}</span>
                    <div className="hp-slot-mini-row__actions">
                      <Button
                        icon={editIcon}
                        design="Transparent"
                        tooltip="Edit fallback overrides"
                        accessibleName="Edit fallback overrides"
                        data-testid={`fallback-edit-${slot.slotId}`}
                        onClick={() => selectSlot(section.id, slot.slotId)}
                      />
                      <Button
                        icon={arrowUpIcon}
                        design="Transparent"
                        disabled={idx === 0}
                        accessibleName="Move fallback up"
                        onClick={() =>
                          reorderShelfSlots(
                            section.id,
                            slot.slotId,
                            rule.fallbackItems[idx - 1].slotId,
                            'fallback',
                          )
                        }
                      />
                      <Button
                        icon={arrowDownIcon}
                        design="Transparent"
                        disabled={idx === rule.fallbackItems.length - 1}
                        accessibleName="Move fallback down"
                        onClick={() =>
                          reorderShelfSlots(
                            section.id,
                            slot.slotId,
                            rule.fallbackItems[idx + 1].slotId,
                            'fallback',
                          )
                        }
                      />
                      <Button
                        icon={deleteIcon}
                        design="Transparent"
                        accessibleName="Remove fallback card"
                        data-testid={`fallback-remove-${slot.slotId}`}
                        onClick={() => removePinnedSlot(section.id, slot.slotId, 'fallback')}
                      />
                    </div>
                  </li>
                );
              })}
            </ul>
          )}

          <Button
            icon={addIcon}
            design="Default"
            disabled={rule.fallbackItems.length >= MAX_FALLBACK_SLOTS}
            data-testid="btn-pick-fallback"
            onClick={() => setFallbackPickerOpen(true)}
          >
            Pick Fallback Content
          </Button>
        </div>
      </fieldset>

      <div className="hp-dynamic-preview" data-testid="dynamic-preview-panel">
        <div className="hp-dynamic-preview__header">
          <div>
            <strong>Live KG Query Preview</strong>
            <div className="hp-dynamic-preview__stats">
              <span data-testid="dynamic-preview-count">
                {previewState.loading
                  ? 'Querying…'
                  : previewState.error
                    ? 'Preview unavailable'
                    : `${previewState.result?.totalMatched ?? 0} matched`}
              </span>
              {previewState.result && (
                <span data-testid="dynamic-preview-ms">
                  · {previewState.result.executionMs}ms
                </span>
              )}
            </div>
          </div>
          <Button
            icon={refreshIcon}
            design="Transparent"
            tooltip="Re-run preview query"
            accessibleName="Refresh dynamic preview"
            data-testid="btn-refresh-dynamic-preview"
            onClick={() => setRefreshTick((t) => t + 1)}
          />
        </div>

        {isUsingOfflineSampleCatalog() && (
          <div className="hp-sample-catalog-banner" data-testid="dynamic-sample-catalog-banner">
            <Tag colorScheme="1">Sample Data</Tag>
            <span>Offline sample catalog (live CAP search connects in PR 4)</span>
          </div>
        )}

        {showFallbackNotice && (
          <div className="hp-dynamic-preview__fallback" data-testid="dynamic-fallback-badge">
            <Tag colorScheme="2">Fallback active</Tag>
            <span>
              {rule.fallbackMode === 'relax_freshness'
                ? 'Freshness window relaxed to populate shelf.'
                : 'Dynamic query matched 0 items; pinned fallback cards will render.'}
            </span>
          </div>
        )}

        {previewState.error && (
          <span className="hp-field__error" data-testid="dynamic-preview-error">
            {previewState.error}
          </span>
        )}

        {previewState.result && previewState.result.items.length > 0 ? (
          <ul className="hp-dynamic-preview__list" data-testid="dynamic-preview-items">
            {previewState.result.items.map((item, idx) => (
              <li
                key={`${item.kind ?? 'item'}-${item.refSlugOrId ?? idx}`}
                className="hp-dynamic-preview__item"
              >
                <span className="hp-dynamic-preview__title">{item.title}</span>
                {item.kind && <Tag colorScheme="6">{item.kind}</Tag>}
              </li>
            ))}
          </ul>
        ) : (
          !previewState.loading &&
          !previewState.error && (
            <div className="hp-dynamic-preview__empty" data-testid="dynamic-preview-empty">
              0 dynamic matches for current KG rule.
            </div>
          )
        )}
      </div>

      <CurationPickerDrawer
        open={fallbackPickerOpen}
        title="Pick Fallback Content"
        existingKeys={existingFallbackKeys}
        onSelect={handleAddFallbackItem}
        onClose={() => setFallbackPickerOpen(false)}
      />
    </div>
  );
}
