import { useMemo, useState } from 'react';
import { Button } from '@ui5/webcomponents-react/Button';
import { Input } from '@ui5/webcomponents-react/Input';
import { Option } from '@ui5/webcomponents-react/Option';
import { Select } from '@ui5/webcomponents-react/Select';
import { Tag } from '@ui5/webcomponents-react/Tag';
import { TextArea } from '@ui5/webcomponents-react/TextArea';
import addIcon from '@ui5/webcomponents-icons/dist/add.js';
import deleteIcon from '@ui5/webcomponents-icons/dist/delete.js';
import editIcon from '@ui5/webcomponents-icons/dist/edit.js';
import navLeftIcon from '@ui5/webcomponents-icons/dist/navigation-left-arrow.js';
import arrowDownIcon from '@ui5/webcomponents-icons/dist/slim-arrow-down.js';
import arrowUpIcon from '@ui5/webcomponents-icons/dist/slim-arrow-up.js';
import {
  resolveCardDisplay,
  SHELF_DENSITIES,
  SHELF_VARIANTS,
  type CustomShelfSection,
  type ResolvedCardData,
  type ShelfDensity,
  type ShelfVariant,
} from '@tutorials/homepage-layout';
import {
  curatableItemToResolvedCard,
  type CuratableItem,
} from '../../lib/curation-client';
import { MAX_MANUAL_SLOTS, useEditorStore } from '../../store/useEditorStore';
import CardOverridePanel from './CardOverridePanel';
import CurationPickerDrawer from './CurationPickerDrawer';
import DynamicRuleBuilder, { DEFAULT_DYNAMIC_SHELF_RULE } from './DynamicRuleBuilder';
import {
  CampaignWindowEditor,
  CharacterCounter,
  PersonaTagsEditor,
  SafeUrlInput,
} from './SharedInspectorControls';

export interface ShelfInspectorPanelProps {
  section: CustomShelfSection;
}

export default function ShelfInspectorPanel({ section }: ShelfInspectorPanelProps) {
  const selectedSlotId = useEditorStore((s) => s.selectedSlotId);
  const previewContextOverrides = useEditorStore((s) => s.previewContextOverrides);
  const updateSection = useEditorStore((s) => s.updateSection);
  const selectSection = useEditorStore((s) => s.selectSection);
  const selectSlot = useEditorStore((s) => s.selectSlot);
  const addPinnedSlot = useEditorStore((s) => s.addPinnedSlot);
  const removePinnedSlot = useEditorStore((s) => s.removePinnedSlot);
  const reorderShelfSlots = useEditorStore((s) => s.reorderShelfSlots);

  const [pickerOpen, setPickerOpen] = useState(false);

  const resolvedCardsMap =
    (previewContextOverrides?.resolvedCardsMap as Record<string, ResolvedCardData> | undefined) ??
    undefined;

  // Check whether a manual or fallback slot in this shelf is currently selected
  const selectedManualSlot = selectedSlotId
    ? section.manualItems.find((s) => s.slotId === selectedSlotId) ?? null
    : null;
  const selectedFallbackSlot =
    selectedSlotId && !selectedManualSlot
      ? section.dynamicRule?.fallbackItems.find((s) => s.slotId === selectedSlotId) ?? null
      : null;

  const existingManualKeys = useMemo(
    () => new Set(section.manualItems.map((s) => `${s.kind}:${s.refSlugOrId}`)),
    [section.manualItems],
  );

  const handlePickManualContent = (item: CuratableItem) => {
    addPinnedSlot(
      section.id,
      {
        kind: item.kind,
        refSlugOrId: item.refSlugOrId,
        customUrl: item.href,
        requiresLogin: Boolean(item.requiresLogin),
        overrides: {},
      },
      'manual',
      curatableItemToResolvedCard(item),
      { selectAfterAdd: false },
    );
  };

  const pickerDrawer = (
    <CurationPickerDrawer
      open={pickerOpen}
      title={`Pick Content for "${section.title}"`}
      existingKeys={existingManualKeys}
      onSelect={handlePickManualContent}
      onClose={() => setPickerOpen(false)}
    />
  );

  if (selectedManualSlot || selectedFallbackSlot) {
    const slot = selectedManualSlot ?? selectedFallbackSlot!;
    const target = selectedManualSlot ? 'manual' : 'fallback';
    return (
      <>
        <div className="hp-inspector-group" data-testid="shelf-slot-override-view">
          <div className="hp-breadcrumb-row">
            <Button
              icon={navLeftIcon}
              design="Transparent"
              data-testid="btn-back-to-shelf"
              onClick={() => selectSection(section.id)}
            >
              Back to Shelf ({section.title})
            </Button>
          </div>
          <CardOverridePanel
            mode="pinned"
            sectionId={section.id}
            slot={slot}
            target={target}
          />
        </div>
        {pickerDrawer}
      </>
    );
  }

  const updateShelf = (
    updater: (sec: CustomShelfSection) => CustomShelfSection,
    coalesceKey?: string,
  ) => {
    updateSection<CustomShelfSection>(
      section.id,
      (sec) => (sec.type === 'custom-shelf' ? updater(sec) : sec),
      coalesceKey ? { coalesceKey } : undefined,
    );
  };

  const handleDataModeSwitch = (nextMode: 'manual' | 'dynamic') => {
    if (section.dataMode === nextMode) return;
    updateShelf((sec) => ({
      ...sec,
      dataMode: nextMode,
      ...(nextMode === 'dynamic' && !sec.dynamicRule
        ? {
            dynamicRule: {
              ...DEFAULT_DYNAMIC_SHELF_RULE,
              contentTypes: [...DEFAULT_DYNAMIC_SHELF_RULE.contentTypes],
              kgConceptSlugs: [],
              tags: [],
              fallbackItems: [],
            },
          }
        : {}),
    }));
  };

  return (
    <>
    <div className="hp-inspector-group" data-testid="shelf-inspector-panel">
      <div className="hp-field">
        <div className="hp-field__header">
          <span>Shelf Visual Variant</span>
        </div>
        <Select
          data-testid="select-shelf-variant"
          onChange={(e) => {
            const next = e.detail.selectedOption?.dataset.val as ShelfVariant | undefined;
            if (!next) return;
            updateShelf((sec) => ({ ...sec, variant: next }));
          }}
        >
          {SHELF_VARIANTS.map((v) => (
            <Option key={v} data-val={v} selected={section.variant === v}>
              {v}
            </Option>
          ))}
        </Select>
      </div>

      <div className="hp-field">
        <div className="hp-field__header">
          <span>Card Density</span>
        </div>
        <Select
          data-testid="select-shelf-density"
          onChange={(e) => {
            const next = e.detail.selectedOption?.dataset.val as ShelfDensity | undefined;
            if (!next) return;
            updateShelf((sec) => ({ ...sec, density: next }));
          }}
        >
          {SHELF_DENSITIES.map((d) => (
            <Option key={d} data-val={d} selected={section.density === d}>
              {d}
            </Option>
          ))}
        </Select>
      </div>

      <div className="hp-field">
        <div className="hp-field__header">
          <span>Shelf Title</span>
          <CharacterCounter length={section.title.length} max={80} />
        </div>
        <Input
          value={section.title}
          data-testid="input-shelf-title"
          onInput={(e) =>
            updateShelf(
              (sec) => ({ ...sec, title: e.target.value }),
              `sec:${section.id}:title`,
            )
          }
        />
      </div>

      <div className="hp-field">
        <div className="hp-field__header">
          <span>Subtitle</span>
          <CharacterCounter length={(section.subtitle ?? '').length} max={180} />
        </div>
        <TextArea
          rows={2}
          value={section.subtitle ?? ''}
          data-testid="input-shelf-subtitle"
          onInput={(e) =>
            updateShelf(
              (sec) => ({ ...sec, subtitle: e.target.value || undefined }),
              `sec:${section.id}:subtitle`,
            )
          }
        />
      </div>

      <div className="hp-field">
        <div className="hp-field__header">
          <span>UI5 Icon Name (Optional)</span>
          <CharacterCounter length={(section.iconName ?? '').length} max={40} />
        </div>
        <Input
          value={section.iconName ?? ''}
          placeholder="e.g. grid, learning-assistant, da"
          data-testid="input-shelf-icon"
          onInput={(e) =>
            updateShelf(
              (sec) => ({ ...sec, iconName: e.target.value || undefined }),
              `sec:${section.id}:iconName`,
            )
          }
        />
      </div>

      <fieldset className="hp-fieldset">
        <legend className="hp-fieldset__legend">&quot;View All&quot; Link (Optional)</legend>
        <div className="hp-field">
          <div className="hp-field__header">
            <span>Label</span>
            <div className="hp-field__header-actions">
              <CharacterCounter length={(section.viewAll?.label ?? '').length} max={32} />
              {section.viewAll && (
                <Button
                  design="Transparent"
                  data-testid="btn-clear-shelf-viewall"
                  onClick={() => updateShelf((sec) => ({ ...sec, viewAll: undefined }))}
                >
                  Remove
                </Button>
              )}
            </div>
          </div>
          <Input
            value={section.viewAll?.label ?? ''}
            placeholder="e.g. Browse all"
            data-testid="input-shelf-viewall-label"
            onInput={(e) => {
              const label = e.target.value;
              updateShelf(
                (sec) => {
                  if (!label && !sec.viewAll?.href) return { ...sec, viewAll: undefined };
                  return {
                    ...sec,
                    viewAll: { label, href: sec.viewAll?.href ?? '/tutorial-navigator/' },
                  };
                },
                `sec:${section.id}:viewAll.label`,
              );
            }}
          />
        </div>
        <SafeUrlInput
          label="Destination URL"
          value={section.viewAll?.href ?? ''}
          testId="input-shelf-viewall-href"
          onChange={(href) =>
            updateShelf(
              (sec) => {
                if (!href && !sec.viewAll?.label) return { ...sec, viewAll: undefined };
                return {
                  ...sec,
                  viewAll: { label: sec.viewAll?.label ?? 'View all', href },
                };
              },
              `sec:${section.id}:viewAll.href`,
            )
          }
        />
      </fieldset>

      <div className="hp-field">
        <div className="hp-field__header">
          <span>Shelf Data Mode</span>
        </div>
        <div className="hp-segmented-toggle" role="group" aria-label="Shelf data mode">
          <button
            type="button"
            className={[
              'hp-segmented-btn',
              section.dataMode === 'manual' ? 'hp-segmented-btn--active' : '',
            ]
              .filter(Boolean)
              .join(' ')}
            aria-pressed={section.dataMode === 'manual'}
            data-testid="mode-manual"
            onClick={() => handleDataModeSwitch('manual')}
          >
            Manual Curation
          </button>
          <button
            type="button"
            className={[
              'hp-segmented-btn',
              section.dataMode === 'dynamic' ? 'hp-segmented-btn--active' : '',
            ]
              .filter(Boolean)
              .join(' ')}
            aria-pressed={section.dataMode === 'dynamic'}
            data-testid="mode-dynamic"
            onClick={() => handleDataModeSwitch('dynamic')}
          >
            Dynamic Query / KG Rule
          </button>
        </div>
      </div>

      {section.dataMode === 'manual' ? (
        <fieldset className="hp-fieldset" data-testid="manual-curation-section">
          <legend className="hp-fieldset__legend">
            Curated Cards ({section.manualItems.length}/{MAX_MANUAL_SLOTS})
          </legend>

          {section.manualItems.length === 0 ? (
            <div className="hp-empty-hint">
              No curated items yet. Click &quot;Pick Content&quot; to add tutorials, missions, or guides.
            </div>
          ) : (
            <ul className="hp-slot-mini-list" data-testid="manual-slot-list">
              {section.manualItems.map((slot, idx) => {
                const display = resolveCardDisplay(slot, resolvedCardsMap);
                const overrideCount = Object.keys(slot.overrides ?? {}).length;
                return (
                  <li
                    key={slot.slotId}
                    className="hp-slot-mini-row"
                    data-testid={`manual-slot-row-${slot.slotId}`}
                  >
                    <button
                      type="button"
                      className="hp-slot-mini-row__main"
                      data-testid={`manual-slot-edit-${slot.slotId}`}
                      onClick={() => selectSlot(section.id, slot.slotId)}
                    >
                      <span className="hp-slot-mini-row__title">{display.title}</span>
                      <span className="hp-slot-mini-row__meta">
                        <Tag colorScheme="6">{slot.kind}</Tag>
                        {overrideCount > 0 && (
                          <Tag colorScheme="8">{overrideCount} override(s)</Tag>
                        )}
                      </span>
                    </button>
                    <div className="hp-slot-mini-row__actions">
                      <Button
                        icon={editIcon}
                        design="Transparent"
                        tooltip="Edit card overrides"
                        accessibleName="Edit card overrides"
                        onClick={() => selectSlot(section.id, slot.slotId)}
                      />
                      <Button
                        icon={arrowUpIcon}
                        design="Transparent"
                        disabled={idx === 0}
                        accessibleName="Move card up"
                        onClick={() =>
                          reorderShelfSlots(
                            section.id,
                            slot.slotId,
                            section.manualItems[idx - 1].slotId,
                          )
                        }
                      />
                      <Button
                        icon={arrowDownIcon}
                        design="Transparent"
                        disabled={idx === section.manualItems.length - 1}
                        accessibleName="Move card down"
                        onClick={() =>
                          reorderShelfSlots(
                            section.id,
                            slot.slotId,
                            section.manualItems[idx + 1].slotId,
                          )
                        }
                      />
                      <Button
                        icon={deleteIcon}
                        design="Transparent"
                        accessibleName="Remove card"
                        data-testid={`manual-slot-remove-${slot.slotId}`}
                        onClick={() => removePinnedSlot(section.id, slot.slotId)}
                      />
                    </div>
                  </li>
                );
              })}
            </ul>
          )}

          <Button
            icon={addIcon}
            design="Emphasized"
            disabled={section.manualItems.length >= MAX_MANUAL_SLOTS}
            data-testid="btn-pick-manual-content"
            onClick={() => setPickerOpen(true)}
          >
            Pick Content
          </Button>
        </fieldset>
      ) : (
        <DynamicRuleBuilder section={section} />
      )}

      <PersonaTagsEditor
        personaTags={section.personaTags}
        personaHidden={section.personaHidden}
        onChange={({ personaTags, personaHidden }) =>
          updateShelf((sec) => ({ ...sec, personaTags, personaHidden }))
        }
      />

      <CampaignWindowEditor
        campaignWindow={section.campaignWindow}
        onChange={(campaignWindow) => updateShelf((sec) => ({ ...sec, campaignWindow }))}
      />
    </div>
    {pickerDrawer}
    </>
  );
}
