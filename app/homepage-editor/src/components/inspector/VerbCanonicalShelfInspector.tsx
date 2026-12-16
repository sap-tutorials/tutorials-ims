import { useMemo, useState } from 'react';
import { Button } from '@ui5/webcomponents-react/Button';
import { Input } from '@ui5/webcomponents-react/Input';
import { Option } from '@ui5/webcomponents-react/Option';
import { Select } from '@ui5/webcomponents-react/Select';
import { Switch } from '@ui5/webcomponents-react/Switch';
import { Tag } from '@ui5/webcomponents-react/Tag';
import { TextArea } from '@ui5/webcomponents-react/TextArea';
import addIcon from '@ui5/webcomponents-icons/dist/add.js';
import deleteIcon from '@ui5/webcomponents-icons/dist/delete.js';
import editIcon from '@ui5/webcomponents-icons/dist/edit.js';
import navLeftIcon from '@ui5/webcomponents-icons/dist/navigation-left-arrow.js';
import arrowDownIcon from '@ui5/webcomponents-icons/dist/slim-arrow-down.js';
import arrowUpIcon from '@ui5/webcomponents-icons/dist/slim-arrow-up.js';
import {
  DEFAULT_SHELF_LABELS,
  resolveCardDisplay,
  SHELF_DENSITIES,
  SHELF_VARIANTS,
  type HomepageLinkStatus,
  type ShelfDensity,
  type ShelfVariant,
  type VerbCanonicalShelfSection,
} from '@tutorials/homepage-layout';
import type { CuratableItem } from '../../lib/curation-client';
import { MAX_CANONICAL_SLOTS, useEditorStore } from '../../store/useEditorStore';
import CardOverridePanel from './CardOverridePanel';
import CurationPickerDrawer from './CurationPickerDrawer';
import {
  CampaignWindowEditor,
  CharacterCounter,
  PersonaTagsEditor,
} from './SharedInspectorControls';

export interface VerbCanonicalShelfInspectorProps {
  section: VerbCanonicalShelfSection;
}

const LINK_STATUS_OPTIONS: Array<{ val: string; label: string }> = [
  { val: 'AUTO', label: 'Auto' },
  { val: 'OK', label: 'OK' },
  { val: 'BROKEN', label: 'BROKEN' },
  { val: 'SLOW', label: 'SLOW' },
];

function linkStatusColorScheme(status: HomepageLinkStatus): string {
  switch (status) {
    case 'OK':
      return '8';
    case 'BROKEN':
      return '2';
    case 'SLOW':
      return '1';
    default:
      return '10';
  }
}

export default function VerbCanonicalShelfInspector({
  section,
}: VerbCanonicalShelfInspectorProps) {
  const selectedSlotId = useEditorStore((s) => s.selectedSlotId);
  const updateSection = useEditorStore((s) => s.updateSection);
  const selectSection = useEditorStore((s) => s.selectSection);
  const selectSlot = useEditorStore((s) => s.selectSlot);
  const addCanonicalSlot = useEditorStore((s) => s.addCanonicalSlot);
  const removeCanonicalSlot = useEditorStore((s) => s.removeCanonicalSlot);
  const updateCanonicalSlot = useEditorStore((s) => s.updateCanonicalSlot);
  const reorderShelfSlots = useEditorStore((s) => s.reorderShelfSlots);

  const [pickerOpen, setPickerOpen] = useState(false);

  const sortedItems = useMemo(
    () => [...section.items].sort((a, b) => (a.sortOrder ?? 100) - (b.sortOrder ?? 100)),
    [section.items],
  );

  const existingUrls = useMemo(() => new Set(section.items.map((i) => i.url)), [section.items]);

  const selectedSlot = selectedSlotId
    ? section.items.find((s) => s.slotId === selectedSlotId) ?? null
    : null;

  const handlePickItem = (item: CuratableItem) => {
    addCanonicalSlot(
      section.id,
      {
        title: item.title,
        url: item.href,
        description: item.summary,
        badge: item.badge ?? null,
        isExternal: item.isExternal ?? item.href.startsWith('https://'),
        isActive: true,
        requiresLogin: Boolean(item.requiresLogin),
        linkStatus: 'OK',
      },
      { selectAfterAdd: false },
    );
  };

  const pickerDrawer = (
    <CurationPickerDrawer
      open={pickerOpen}
      title={`Pick Content for ${section.shelfKey}`}
      existingKeys={existingUrls}
      onSelect={handlePickItem}
      onClose={() => setPickerOpen(false)}
    />
  );

  if (selectedSlot) {
    return (
      <>
        <div className="hp-inspector-group" data-testid="canonical-slot-override-view">
          <div className="hp-breadcrumb-row">
            <Button
              icon={navLeftIcon}
              design="Transparent"
              data-testid="btn-back-to-shelf"
              onClick={() => selectSection(section.id)}
            >
              Back to {section.shelfKey}
            </Button>
          </div>
          <CardOverridePanel mode="canonical" sectionId={section.id} slot={selectedSlot} />
        </div>
        {pickerDrawer}
      </>
    );
  }

  const updateCanonicalShelf = (
    updater: (sec: VerbCanonicalShelfSection) => VerbCanonicalShelfSection,
    coalesceKey?: string,
  ) => {
    updateSection<VerbCanonicalShelfSection>(
      section.id,
      (sec) => (sec.type === 'verb-canonical-shelf' ? updater(sec) : sec),
      coalesceKey ? { coalesceKey } : undefined,
    );
  };

  const handleAddBlankLink = () => {
    addCanonicalSlot(
      section.id,
      {
        title: 'New Canonical Resource',
        url: '/tutorial-navigator/',
        description: 'Curated developer resource',
        isExternal: false,
        isActive: true,
        requiresLogin: false,
        linkStatus: 'OK',
      },
      { selectAfterAdd: true },
    );
  };

  return (
    <>
    <div className="hp-inspector-group" data-testid="verb-canonical-inspector-panel">
      <div className="hp-draft-isolation-box" data-testid="verb-draft-isolation-note">
        <div className="hp-draft-isolation-box__header">
          <Tag colorScheme="5">{section.shelfKey}</Tag>
          <span>{DEFAULT_SHELF_LABELS[section.shelfKey]}</span>
        </div>
        <p className="hp-draft-isolation-box__text">
          Draft edits stay isolated until Publish syncs canonical <code>HomepageShelves</code>.
        </p>
      </div>

      <div className="hp-field">
        <div className="hp-field__header">
          <span>Shelf Visual Variant</span>
        </div>
        <Select
          data-testid="select-shelf-variant"
          onChange={(e) => {
            const next = e.detail.selectedOption?.dataset.val as ShelfVariant | undefined;
            if (!next) return;
            updateCanonicalShelf((sec) => ({ ...sec, variant: next }));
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
            updateCanonicalShelf((sec) => ({ ...sec, density: next }));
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
          <span>Title Override (Optional)</span>
          <CharacterCounter length={(section.titleOverride ?? '').length} max={80} />
        </div>
        <Input
          value={section.titleOverride ?? ''}
          placeholder={DEFAULT_SHELF_LABELS[section.shelfKey]}
          data-testid="input-canonical-title-override"
          onInput={(e) =>
            updateCanonicalShelf(
              (sec) => ({ ...sec, titleOverride: e.target.value || undefined }),
              `sec:${section.id}:titleOverride`,
            )
          }
        />
      </div>

      <div className="hp-field">
        <div className="hp-field__header">
          <span>Subtitle Override (Optional)</span>
          <CharacterCounter length={(section.subtitleOverride ?? '').length} max={180} />
        </div>
        <TextArea
          rows={2}
          value={section.subtitleOverride ?? ''}
          placeholder="Optional shelf intro copy"
          data-testid="input-canonical-subtitle-override"
          onInput={(e) =>
            updateCanonicalShelf(
              (sec) => ({ ...sec, subtitleOverride: e.target.value || undefined }),
              `sec:${section.id}:subtitleOverride`,
            )
          }
        />
      </div>

      <fieldset className="hp-fieldset">
        <legend className="hp-fieldset__legend">
          Canonical Links ({sortedItems.length}/{MAX_CANONICAL_SLOTS})
        </legend>

        <ul className="hp-canonical-list" data-testid="canonical-slot-list">
          {sortedItems.map((slot, idx) => {
            const display = resolveCardDisplay(slot);
            const effectiveStatus = (slot.linkStatusOverride ||
              slot.linkStatus ||
              'UNKNOWN') as HomepageLinkStatus;
            const overrideCount = Object.keys(slot.overrides ?? {}).length;

            return (
              <li
                key={slot.slotId}
                className={[
                  'hp-canonical-row',
                  !slot.isActive ? 'hp-canonical-row--inactive' : '',
                ]
                  .filter(Boolean)
                  .join(' ')}
                data-testid={`canonical-row-${slot.slotId}`}
              >
                <div className="hp-canonical-row__top">
                  <button
                    type="button"
                    className="hp-slot-mini-row__main"
                    data-testid={`canonical-edit-${slot.slotId}`}
                    onClick={() => selectSlot(section.id, slot.slotId)}
                  >
                    <span className="hp-slot-mini-row__title">{display.title}</span>
                    <span className="hp-canonical-row__url">{slot.url}</span>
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
                      accessibleName="Move link up"
                      onClick={() =>
                        reorderShelfSlots(section.id, slot.slotId, sortedItems[idx - 1].slotId)
                      }
                    />
                    <Button
                      icon={arrowDownIcon}
                      design="Transparent"
                      disabled={idx === sortedItems.length - 1}
                      accessibleName="Move link down"
                      onClick={() =>
                        reorderShelfSlots(section.id, slot.slotId, sortedItems[idx + 1].slotId)
                      }
                    />
                    <Button
                      icon={deleteIcon}
                      design="Transparent"
                      accessibleName="Remove canonical link"
                      data-testid={`canonical-remove-${slot.slotId}`}
                      onClick={() => removeCanonicalSlot(section.id, slot.slotId)}
                    />
                  </div>
                </div>

                <div className="hp-canonical-row__controls">
                  <label className="hp-canonical-row__toggle">
                    <span>Active</span>
                    <Switch
                      checked={slot.isActive}
                      data-testid={`canonical-active-${slot.slotId}`}
                      onChange={(e) =>
                        updateCanonicalSlot(section.id, slot.slotId, (item) => ({
                          ...item,
                          isActive: Boolean(e.target.checked),
                        }))
                      }
                    />
                  </label>

                  <Tag
                    colorScheme={linkStatusColorScheme(effectiveStatus)}
                    data-testid={`canonical-status-badge-${slot.slotId}`}
                  >
                    {effectiveStatus}
                  </Tag>

                  {overrideCount > 0 && <Tag colorScheme="8">{overrideCount} ovr</Tag>}

                  <Select
                    className="hp-canonical-status-select"
                    data-testid={`canonical-status-override-${slot.slotId}`}
                    onChange={(e) => {
                      const raw = e.detail.selectedOption?.dataset.val;
                      if (!raw) return;
                      const nextVal: HomepageLinkStatus | null =
                        raw === 'AUTO' ? null : (raw as HomepageLinkStatus);
                      updateCanonicalSlot(section.id, slot.slotId, (item) => ({
                        ...item,
                        linkStatusOverride: nextVal,
                      }));
                    }}
                  >
                    {LINK_STATUS_OPTIONS.map((opt) => (
                      <Option
                        key={opt.val}
                        data-val={opt.val}
                        selected={(slot.linkStatusOverride ?? 'AUTO') === opt.val}
                      >
                        {opt.label}
                      </Option>
                    ))}
                  </Select>
                </div>
              </li>
            );
          })}
        </ul>

        <div className="hp-action-row">
          <Button
            icon={addIcon}
            design="Emphasized"
            disabled={section.items.length >= MAX_CANONICAL_SLOTS}
            data-testid="btn-pick-canonical-content"
            onClick={() => setPickerOpen(true)}
          >
            Pick Content
          </Button>
          <Button
            icon={addIcon}
            design="Default"
            disabled={section.items.length >= MAX_CANONICAL_SLOTS}
            data-testid="btn-add-canonical-link"
            onClick={handleAddBlankLink}
          >
            Add Link
          </Button>
        </div>
      </fieldset>

      <PersonaTagsEditor
        personaTags={section.personaTags}
        personaHidden={section.personaHidden}
        onChange={({ personaTags, personaHidden }) =>
          updateCanonicalShelf((sec) => ({ ...sec, personaTags, personaHidden }))
        }
      />

      <CampaignWindowEditor
        campaignWindow={section.campaignWindow}
        onChange={(campaignWindow) => updateCanonicalShelf((sec) => ({ ...sec, campaignWindow }))}
      />
    </div>
    {pickerDrawer}
    </>
  );
}
