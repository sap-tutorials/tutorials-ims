import { Button } from '@ui5/webcomponents-react/Button';
import { Input } from '@ui5/webcomponents-react/Input';
import { Switch } from '@ui5/webcomponents-react/Switch';
import { TextArea } from '@ui5/webcomponents-react/TextArea';
import deleteIcon from '@ui5/webcomponents-icons/dist/delete.js';
import duplicateIcon from '@ui5/webcomponents-icons/dist/duplicate.js';
import { BLOCK_REGISTRY, type LayoutSection } from '@tutorials/homepage-layout';
import { useEditorStore } from '../store/useEditorStore';
import {
  EditorialCalloutInspector,
  SystemBandInspector,
} from './inspector/EditorialAndSystemInspector';
import HeroInspectorPanel from './inspector/HeroInspectorPanel';
import ShelfInspectorPanel from './inspector/ShelfInspectorPanel';
import VerbCanonicalShelfInspector from './inspector/VerbCanonicalShelfInspector';

function renderSectionInspector(section: LayoutSection) {
  switch (section.type) {
    case 'hero-banner':
    case 'announcement-strip':
      return <HeroInspectorPanel section={section} />;
    case 'custom-shelf':
      return <ShelfInspectorPanel section={section} />;
    case 'verb-canonical-shelf':
      return <VerbCanonicalShelfInspector section={section} />;
    case 'editorial-callout':
      return <EditorialCalloutInspector section={section} />;
    default:
      return <SystemBandInspector section={section} />;
  }
}

export default function PropertyInspectorPane() {
  const present = useEditorStore((s) => s.present);
  const selectedSectionId = useEditorStore((s) => s.selectedSectionId);
  const selectedSlotId = useEditorStore((s) => s.selectedSlotId);
  const validation = useEditorStore((s) => s.validation);

  const updateSeoMeta = useEditorStore((s) => s.updateSeoMeta);
  const updateSection = useEditorStore((s) => s.updateSection);
  const duplicateSection = useEditorStore((s) => s.duplicateSection);
  const removeSection = useEditorStore((s) => s.removeSection);

  const selected = present.sections.find((s) => s.id === selectedSectionId) ?? null;

  const hasValidSelectedSlot = Boolean(
    selected &&
      selectedSlotId &&
      ((selected.type === 'custom-shelf' &&
        (selected.manualItems.some((s) => s.slotId === selectedSlotId) ||
          Boolean(
            selected.dynamicRule?.fallbackItems.some((s) => s.slotId === selectedSlotId),
          ))) ||
        (selected.type === 'verb-canonical-shelf' &&
          selected.items.some((s) => s.slotId === selectedSlotId))),
  );

  const sectionDiagnostics = selected
    ? validation.diagnostics.filter(
        (d) =>
          d.sectionId === selected.id &&
          (!hasValidSelectedSlot || !d.slotId || d.slotId === selectedSlotId),
      )
    : validation.diagnostics.filter((d) => !d.sectionId);

  return (
    <aside
      className="hp-pane-inspector"
      aria-label="Property inspector"
      data-testid="pane-inspector"
    >
      <div className="hp-pane-header">
        <div>
          <h2 className="hp-pane-title">
            {selected
              ? hasValidSelectedSlot
                ? 'Card Overrides'
                : BLOCK_REGISTRY[selected.type]?.label || selected.type
              : 'Page SEO Settings'}
          </h2>
          <span className="hp-pane-subtitle">
            {selected
              ? hasValidSelectedSlot && selectedSlotId
                ? `Slot: ${selectedSlotId.slice(0, 8)}…`
                : `Block ID: ${selected.id.slice(0, 8)}…`
              : `Workspace: ${present.pageSlug}`}
          </span>
        </div>
        {selected && !hasValidSelectedSlot && (
          <div style={{ display: 'flex', gap: '0.2rem' }}>
            <Button
              icon={duplicateIcon}
              design="Transparent"
              tooltip={
                BLOCK_REGISTRY[selected.type]?.singleton
                  ? 'Singleton system band cannot be duplicated'
                  : 'Duplicate section'
              }
              accessibleName="Duplicate section"
              disabled={
                present.sections.length >= 30 ||
                Boolean(BLOCK_REGISTRY[selected.type]?.singleton)
              }
              data-testid="btn-duplicate-section"
              onClick={() => duplicateSection(selected.id)}
            />
            <Button
              icon={deleteIcon}
              design="Transparent"
              tooltip="Delete section"
              accessibleName="Delete section"
              disabled={present.sections.length <= 1}
              data-testid="btn-delete-section"
              onClick={() => removeSection(selected.id)}
            />
          </div>
        )}
      </div>

      <div className="hp-pane-body">
        {!selected ? (
          <div className="hp-inspector-section" data-testid="inspector-seo">
            <div className="hp-field">
              <div className="hp-field__header">
                <span>SEO Title</span>
                <span className="hp-field__counter">{present.seoMeta.title.length}/80</span>
              </div>
              <Input
                value={present.seoMeta.title}
                data-testid="input-seo-title"
                onInput={(e) =>
                  updateSeoMeta(
                    { title: e.target.value },
                    { coalesceKey: `seo:${present.pageSlug}:title` },
                  )
                }
              />
            </div>

            <div className="hp-field">
              <div className="hp-field__header">
                <span>SEO Description</span>
                <span className="hp-field__counter">
                  {present.seoMeta.description.length}/200
                </span>
              </div>
              <TextArea
                rows={4}
                value={present.seoMeta.description}
                data-testid="input-seo-description"
                onInput={(e) =>
                  updateSeoMeta(
                    { description: e.target.value },
                    { coalesceKey: `seo:${present.pageSlug}:desc` },
                  )
                }
              />
            </div>
          </div>
        ) : (
          <div className="hp-inspector-section" data-testid="inspector-section">
            {!hasValidSelectedSlot && (
              <label className="hp-switch-row">
                <span>Visible on live page</span>
                <Switch
                  checked={selected.visible}
                  data-testid="inspector-visible-switch"
                  onChange={(e) =>
                    updateSection(selected.id, (sec) => ({
                      ...sec,
                      visible: Boolean(e.target.checked),
                    }))
                  }
                />
              </label>
            )}

            {renderSectionInspector(selected)}
          </div>
        )}

        {sectionDiagnostics.length > 0 && (
          <div className="hp-diag-list" data-testid="inspector-diagnostics">
            {sectionDiagnostics.map((d, idx) => (
              <div
                key={`${d.code}-${d.fieldPath}-${idx}`}
                className={`hp-diag-item hp-diag-item--${d.severity}`}
              >
                <strong>{d.code}</strong>: {d.message}
              </div>
            ))}
          </div>
        )}
      </div>
    </aside>
  );
}
