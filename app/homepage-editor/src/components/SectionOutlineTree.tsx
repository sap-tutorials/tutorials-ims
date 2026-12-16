import { useMemo, useState } from 'react';
import {
  closestCenter,
  DndContext,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core';
import {
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { Button } from '@ui5/webcomponents-react/Button';
import { Tag } from '@ui5/webcomponents-react/Tag';
import addIcon from '@ui5/webcomponents-icons/dist/add.js';
import deleteIcon from '@ui5/webcomponents-icons/dist/delete.js';
import duplicateIcon from '@ui5/webcomponents-icons/dist/duplicate.js';
import hideIcon from '@ui5/webcomponents-icons/dist/hide.js';
import showIcon from '@ui5/webcomponents-icons/dist/show.js';
import arrowDownIcon from '@ui5/webcomponents-icons/dist/slim-arrow-down.js';
import arrowRightIcon from '@ui5/webcomponents-icons/dist/slim-arrow-right.js';
import arrowUpIcon from '@ui5/webcomponents-icons/dist/slim-arrow-up.js';
import {
  BLOCK_REGISTRY,
  resolveCardDisplay,
  type CanonicalShelfSlot,
  type LayoutSection,
  type PinnedCardSlot,
  type ResolvedCardData,
} from '@tutorials/homepage-layout';
import { useEditorStore } from '../store/useEditorStore';
import AddSectionDialog from './AddSectionDialog';

function getSectionDisplayLabel(section: LayoutSection): string {
  switch (section.type) {
    case 'hero-banner':
      return section.headline || 'Hero Banner';
    case 'announcement-strip':
      return section.liveStatusSource !== 'manual'
        ? `Banner (${section.liveStatusSource})`
        : section.badgeText || section.message.slice(0, 28);
    case 'custom-shelf':
      return section.title || 'Custom Shelf';
    case 'verb-canonical-shelf':
      return section.titleOverride || section.shelfKey.replace(/_/g, ' ');
    case 'editorial-callout':
      return section.heading || 'Editorial Spotlight';
    case 'verb-extra-section':
      return `Extra: ${section.extraKind}`;
    default:
      return section.heading || BLOCK_REGISTRY[section.type]?.label || section.type;
  }
}

interface ChildSlotInfo {
  slotId: string;
  label: string;
  isCanonical: boolean;
  isActive: boolean;
}

function getSectionChildSlots(
  section: LayoutSection,
  resolvedCardsMap?: Record<string, ResolvedCardData>,
): ChildSlotInfo[] {
  if (section.type === 'custom-shelf' && section.dataMode === 'manual') {
    return section.manualItems.map((slot: PinnedCardSlot) => {
      const display = resolveCardDisplay(slot, resolvedCardsMap);
      return {
        slotId: slot.slotId,
        label: display.title,
        isCanonical: false,
        isActive: true,
      };
    });
  }
  if (section.type === 'verb-canonical-shelf') {
    const sorted = [...section.items].sort((a, b) => (a.sortOrder ?? 100) - (b.sortOrder ?? 100));
    return sorted.map((slot: CanonicalShelfSlot) => {
      const display = resolveCardDisplay(slot, resolvedCardsMap);
      return {
        slotId: slot.slotId,
        label: display.title,
        isCanonical: true,
        isActive: slot.isActive !== false,
      };
    });
  }
  return [];
}

interface SortableChildSlotRowProps {
  sectionId: string;
  slot: ChildSlotInfo;
  idx: number;
  total: number;
  isSelected: boolean;
  onSelect: () => void;
  onMove: (direction: 'up' | 'down') => void;
  onRemove: () => void;
}

function SortableChildSlotRow({
  slot,
  idx,
  total,
  isSelected,
  onSelect,
  onMove,
  onRemove,
}: SortableChildSlotRowProps) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: slot.slotId,
  });

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
  };

  return (
    <li
      ref={setNodeRef}
      style={style}
      className={[
        'hp-outline-slot-item',
        isSelected ? 'hp-outline-slot-item--selected' : '',
        !slot.isActive ? 'hp-outline-slot-item--inactive' : '',
        isDragging ? 'hp-outline-item--dragging' : '',
      ]
        .filter(Boolean)
        .join(' ')}
      data-testid={`outline-slot-${slot.slotId}`}
    >
      <button
        type="button"
        className="hp-drag-handle hp-drag-handle--slot"
        aria-label={`Drag card ${slot.label}`}
        data-testid={`slot-drag-handle-${slot.slotId}`}
        {...attributes}
        {...listeners}
      >
        ⋮⋮
      </button>

      <button
        type="button"
        className="hp-outline-slot-item__main"
        data-testid={`outline-slot-select-${slot.slotId}`}
        onClick={onSelect}
      >
        <span className="hp-outline-slot-item__label">{slot.label}</span>
        {!slot.isActive && <span className="hp-outline-slot-item__badge">Hidden</span>}
      </button>

      <div className="hp-outline-slot-actions">
        <Button
          icon={arrowUpIcon}
          design="Transparent"
          disabled={idx === 0}
          tooltip="Move card up"
          accessibleName="Move card up"
          data-testid={`slot-move-up-${slot.slotId}`}
          onClick={() => onMove('up')}
        />
        <Button
          icon={arrowDownIcon}
          design="Transparent"
          disabled={idx === total - 1}
          tooltip="Move card down"
          accessibleName="Move card down"
          data-testid={`slot-move-down-${slot.slotId}`}
          onClick={() => onMove('down')}
        />
        <Button
          icon={deleteIcon}
          design="Transparent"
          tooltip="Remove card from shelf"
          accessibleName="Remove card from shelf"
          data-testid={`slot-remove-${slot.slotId}`}
          onClick={onRemove}
        />
      </div>
    </li>
  );
}

interface SortableSectionNodeProps {
  section: LayoutSection;
  idx: number;
  totalSections: number;
  isSelected: boolean;
  selectedSlotId: string | null;
  severity: 'error' | 'warning' | null;
  childSlots: ChildSlotInfo[];
  isExpanded: boolean;
  onToggleExpand: () => void;
  onSelectSection: () => void;
  onSelectSlot: (slotId: string) => void;
  onMoveSection: (direction: 'up' | 'down') => void;
  onToggleVisibility: () => void;
  onDuplicateSection: () => void;
  onRemoveSection: () => void;
  onReorderSlots: (activeSlotId: string, overSlotId: string) => void;
  onRemoveSlot: (slotId: string, isCanonical: boolean) => void;
}

function SortableSectionNode({
  section,
  idx,
  totalSections,
  isSelected,
  selectedSlotId,
  severity,
  childSlots,
  isExpanded,
  onToggleExpand,
  onSelectSection,
  onSelectSlot,
  onMoveSection,
  onToggleVisibility,
  onDuplicateSection,
  onRemoveSection,
  onReorderSlots,
  onRemoveSlot,
}: SortableSectionNodeProps) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: section.id,
  });

  const slotSensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const meta = BLOCK_REGISTRY[section.type];
  const label = getSectionDisplayLabel(section);
  const canHaveSlots =
    (section.type === 'custom-shelf' && section.dataMode === 'manual') ||
    section.type === 'verb-canonical-shelf';

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
  };

  const handleSlotDragEnd = (event: DragEndEvent) => {
    const activeId = String(event.active.id);
    const overId = event.over ? String(event.over.id) : null;
    if (overId && activeId !== overId) {
      onReorderSlots(activeId, overId);
    }
  };

  return (
    <li
      ref={setNodeRef}
      style={style}
      className={[
        'hp-outline-node',
        isDragging ? 'hp-outline-item--dragging' : '',
      ]
        .filter(Boolean)
        .join(' ')}
      data-testid={`outline-item-${section.id}`}
    >
      <div
        className={[
          'hp-outline-item',
          isSelected && !selectedSlotId ? 'hp-outline-item--selected' : '',
          !section.visible ? 'hp-outline-item--hidden' : '',
        ]
          .filter(Boolean)
          .join(' ')}
      >
        <button
          type="button"
          className="hp-drag-handle"
          aria-label={`Drag to reorder ${label}`}
          data-testid={`drag-handle-${section.id}`}
          {...attributes}
          {...listeners}
        >
          ⋮⋮
        </button>

        {canHaveSlots && (
          <Button
            icon={isExpanded ? arrowDownIcon : arrowRightIcon}
            design="Transparent"
            className="hp-outline-expand-btn"
            tooltip={isExpanded ? 'Collapse shelf cards' : 'Expand shelf cards'}
            accessibleName={isExpanded ? 'Collapse shelf cards' : 'Expand shelf cards'}
            aria-expanded={isExpanded}
            data-testid={`expand-slots-${section.id}`}
            onClick={onToggleExpand}
          />
        )}

        <button
          type="button"
          className="hp-outline-item__main"
          data-testid={`outline-select-${section.id}`}
          onClick={onSelectSection}
        >
          <span className="hp-outline-item__label">{label}</span>
          <span className="hp-outline-item__meta">
            {severity && (
              <span
                className={`hp-diag-dot hp-diag-dot--${severity}`}
                title={`Has ${severity} diagnostics`}
                data-testid={`outline-diag-${section.id}`}
              />
            )}
            <Tag colorScheme={meta?.category === 'system' ? '10' : '6'}>
              {meta?.category === 'system' ? 'System' : 'Merchandising'}
            </Tag>
            {canHaveSlots && (
              <span className="hp-outline-slot-count">
                {childSlots.length} {childSlots.length === 1 ? 'card' : 'cards'}
              </span>
            )}
            {section.type === 'custom-shelf' && section.dataMode === 'dynamic' && (
              <Tag colorScheme="8">KG Dynamic</Tag>
            )}
          </span>
        </button>

        <div className="hp-outline-actions">
          <Button
            icon={arrowUpIcon}
            design="Transparent"
            disabled={idx === 0}
            tooltip="Move section up"
            accessibleName="Move section up"
            data-testid={`outline-move-up-${section.id}`}
            onClick={() => onMoveSection('up')}
          />
          <Button
            icon={arrowDownIcon}
            design="Transparent"
            disabled={idx === totalSections - 1}
            tooltip="Move section down"
            accessibleName="Move section down"
            data-testid={`outline-move-down-${section.id}`}
            onClick={() => onMoveSection('down')}
          />
          <Button
            icon={section.visible ? showIcon : hideIcon}
            design="Transparent"
            tooltip={section.visible ? 'Hide section' : 'Show section'}
            accessibleName={section.visible ? 'Hide section' : 'Show section'}
            data-testid={`toggle-vis-${section.id}`}
            onClick={onToggleVisibility}
          />
          <Button
            icon={duplicateIcon}
            design="Transparent"
            disabled={totalSections >= 30 || Boolean(meta?.singleton)}
            tooltip={
              meta?.singleton ? 'Singleton band cannot be duplicated' : 'Duplicate section'
            }
            accessibleName="Duplicate section"
            data-testid={`outline-duplicate-${section.id}`}
            onClick={onDuplicateSection}
          />
          <Button
            icon={deleteIcon}
            design="Transparent"
            disabled={totalSections <= 1}
            tooltip="Delete section"
            accessibleName="Delete section"
            data-testid={`outline-delete-${section.id}`}
            onClick={onRemoveSection}
          />
        </div>
      </div>

      {canHaveSlots && isExpanded && (
        <div className="hp-outline-slots" data-testid={`outline-slots-${section.id}`}>
          {childSlots.length === 0 ? (
            <div className="hp-outline-slots__empty">No cards curated yet</div>
          ) : (
            <DndContext
              sensors={slotSensors}
              collisionDetection={closestCenter}
              onDragEnd={handleSlotDragEnd}
            >
              <SortableContext
                items={childSlots.map((c) => c.slotId)}
                strategy={verticalListSortingStrategy}
              >
                <ul className="hp-outline-slot-list">
                  {childSlots.map((slot, slotIdx) => (
                    <SortableChildSlotRow
                      key={slot.slotId}
                      sectionId={section.id}
                      slot={slot}
                      idx={slotIdx}
                      total={childSlots.length}
                      isSelected={isSelected && selectedSlotId === slot.slotId}
                      onSelect={() => onSelectSlot(slot.slotId)}
                      onMove={(dir) => {
                        const targetIdx = dir === 'up' ? slotIdx - 1 : slotIdx + 1;
                        if (targetIdx < 0 || targetIdx >= childSlots.length) return;
                        onReorderSlots(slot.slotId, childSlots[targetIdx].slotId);
                      }}
                      onRemove={() => onRemoveSlot(slot.slotId, slot.isCanonical)}
                    />
                  ))}
                </ul>
              </SortableContext>
            </DndContext>
          )}
        </div>
      )}
    </li>
  );
}

export default function SectionOutlineTree() {
  const present = useEditorStore((s) => s.present);
  const selectedSectionId = useEditorStore((s) => s.selectedSectionId);
  const selectedSlotId = useEditorStore((s) => s.selectedSlotId);
  const validation = useEditorStore((s) => s.validation);
  const previewContextOverrides = useEditorStore((s) => s.previewContextOverrides);

  const selectSection = useEditorStore((s) => s.selectSection);
  const selectSlot = useEditorStore((s) => s.selectSlot);
  const toggleSectionVisibility = useEditorStore((s) => s.toggleSectionVisibility);
  const moveSection = useEditorStore((s) => s.moveSection);
  const reorderSections = useEditorStore((s) => s.reorderSections);
  const reorderShelfSlots = useEditorStore((s) => s.reorderShelfSlots);
  const duplicateSection = useEditorStore((s) => s.duplicateSection);
  const removeSection = useEditorStore((s) => s.removeSection);
  const addSection = useEditorStore((s) => s.addSection);
  const removePinnedSlot = useEditorStore((s) => s.removePinnedSlot);
  const removeCanonicalSlot = useEditorStore((s) => s.removeCanonicalSlot);

  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});
  const [addDialogOpen, setAddDialogOpen] = useState(false);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const resolvedCardsMap = useMemo(
    () =>
      (previewContextOverrides?.resolvedCardsMap as Record<string, ResolvedCardData> | undefined) ??
      undefined,
    [previewContextOverrides],
  );

  const getSectionSeverity = (sectionId: string): 'error' | 'warning' | null => {
    const matches = validation.diagnostics.filter((d) => d.sectionId === sectionId);
    if (matches.some((d) => d.severity === 'error')) return 'error';
    if (matches.some((d) => d.severity === 'warning')) return 'warning';
    return null;
  };

  const handleSectionDragEnd = (event: DragEndEvent) => {
    const activeId = String(event.active.id);
    const overId = event.over ? String(event.over.id) : null;
    if (overId && activeId !== overId) {
      reorderSections(activeId, overId);
    }
  };

  const toggleExpand = (sectionId: string) => {
    setExpandedIds((prev) => ({
      ...prev,
      [sectionId]: !prev[sectionId],
    }));
  };

  return (
    <aside className="hp-pane-outline" aria-label="Section outline" data-testid="pane-outline">
      <div className="hp-pane-header">
        <div>
          <h2 className="hp-pane-title">Page Sections</h2>
          <span className="hp-pane-subtitle">{present.sections.length} / 30 blocks</span>
        </div>
        <Button
          design="Transparent"
          tooltip="Select page SEO settings"
          data-testid="btn-select-page-seo"
          onClick={() => selectSection(null)}
        >
          SEO
        </Button>
      </div>

      <div className="hp-pane-body">
        <DndContext
          sensors={sensors}
          collisionDetection={closestCenter}
          onDragEnd={handleSectionDragEnd}
        >
          <SortableContext
            items={present.sections.map((s) => s.id)}
            strategy={verticalListSortingStrategy}
          >
            <ul className="hp-outline-list" data-testid="section-outline-list">
              {present.sections.map((section, idx) => {
                const isSelected = section.id === selectedSectionId;
                const childSlots = getSectionChildSlots(section, resolvedCardsMap);
                const isExpanded =
                  expandedIds[section.id] !== undefined
                    ? expandedIds[section.id]
                    : isSelected && Boolean(selectedSlotId);

                return (
                  <SortableSectionNode
                    key={section.id}
                    section={section}
                    idx={idx}
                    totalSections={present.sections.length}
                    isSelected={isSelected}
                    selectedSlotId={isSelected ? selectedSlotId : null}
                    severity={getSectionSeverity(section.id)}
                    childSlots={childSlots}
                    isExpanded={isExpanded}
                    onToggleExpand={() => toggleExpand(section.id)}
                    onSelectSection={() => selectSection(section.id)}
                    onSelectSlot={(slotId) => selectSlot(section.id, slotId)}
                    onMoveSection={(dir) => moveSection(section.id, dir)}
                    onToggleVisibility={() => toggleSectionVisibility(section.id)}
                    onDuplicateSection={() => duplicateSection(section.id)}
                    onRemoveSection={() => removeSection(section.id)}
                    onReorderSlots={(activeSlotId, overSlotId) =>
                      reorderShelfSlots(section.id, activeSlotId, overSlotId)
                    }
                    onRemoveSlot={(slotId, isCanonical) =>
                      isCanonical
                        ? removeCanonicalSlot(section.id, slotId)
                        : removePinnedSlot(section.id, slotId)
                    }
                  />
                );
              })}
            </ul>
          </SortableContext>
        </DndContext>
      </div>

      <div className="hp-outline-footer">
        <Button
          icon={addIcon}
          design="Emphasized"
          disabled={present.sections.length >= 30}
          data-testid="btn-open-add-section"
          onClick={() => setAddDialogOpen(true)}
        >
          Add Section / Shelf
        </Button>
        <Button
          icon={addIcon}
          design="Transparent"
          disabled={present.sections.length >= 30}
          data-testid="btn-add-custom-shelf"
          onClick={() => addSection('custom-shelf', selectedSectionId)}
        >
          Quick Add Content Shelf
        </Button>
      </div>

      <AddSectionDialog open={addDialogOpen} onClose={() => setAddDialogOpen(false)} />
    </aside>
  );
}
