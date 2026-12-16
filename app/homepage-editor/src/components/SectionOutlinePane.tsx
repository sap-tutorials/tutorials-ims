import { Button } from '@ui5/webcomponents-react/Button';
import { Tag } from '@ui5/webcomponents-react/Tag';
import showIcon from '@ui5/webcomponents-icons/dist/show.js';
import hideIcon from '@ui5/webcomponents-icons/dist/hide.js';
import arrowUpIcon from '@ui5/webcomponents-icons/dist/slim-arrow-up.js';
import arrowDownIcon from '@ui5/webcomponents-icons/dist/slim-arrow-down.js';
import addIcon from '@ui5/webcomponents-icons/dist/add.js';
import {
  BLOCK_REGISTRY,
  type LayoutSection,
} from '@tutorials/homepage-layout';
import { useEditorStore } from '../store/useEditorStore';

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
      return section.titleOverride || section.shelfKey.replace('_', ' ');
    case 'editorial-callout':
      return section.heading || 'Editorial Spotlight';
    case 'verb-extra-section':
      return `Extra: ${section.extraKind}`;
    default:
      return section.heading || BLOCK_REGISTRY[section.type]?.label || section.type;
  }
}

export default function SectionOutlinePane() {
  const present = useEditorStore((s) => s.present);
  const selectedSectionId = useEditorStore((s) => s.selectedSectionId);
  const validation = useEditorStore((s) => s.validation);

  const selectSection = useEditorStore((s) => s.selectSection);
  const toggleSectionVisibility = useEditorStore((s) => s.toggleSectionVisibility);
  const moveSection = useEditorStore((s) => s.moveSection);
  const addSection = useEditorStore((s) => s.addSection);

  const getSectionSeverity = (sectionId: string): 'error' | 'warning' | null => {
    const matches = validation.diagnostics.filter((d) => d.sectionId === sectionId);
    if (matches.some((d) => d.severity === 'error')) return 'error';
    if (matches.some((d) => d.severity === 'warning')) return 'warning';
    return null;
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
        <ul className="hp-outline-list" data-testid="section-outline-list">
          {present.sections.map((section, idx) => {
            const meta = BLOCK_REGISTRY[section.type];
            const isSelected = section.id === selectedSectionId;
            const severity = getSectionSeverity(section.id);

            return (
              <li
                key={section.id}
                className={[
                  'hp-outline-item',
                  isSelected ? 'hp-outline-item--selected' : '',
                  !section.visible ? 'hp-outline-item--hidden' : '',
                ]
                  .filter(Boolean)
                  .join(' ')}
                data-testid={`outline-item-${section.id}`}
              >
                <button
                  type="button"
                  className="hp-outline-item__main"
                  onClick={() => selectSection(section.id)}
                >
                  <span className="hp-outline-item__label">
                    {getSectionDisplayLabel(section)}
                  </span>
                  <span className="hp-outline-item__meta">
                    {severity && (
                      <span
                        className={`hp-diag-dot hp-diag-dot--${severity}`}
                        title={`Has ${severity} diagnostics`}
                      />
                    )}
                    <Tag colorScheme={meta?.category === 'system' ? '10' : '6'}>
                      {meta?.category === 'system' ? 'System' : 'Shelf / Hero'}
                    </Tag>
                  </span>
                </button>

                <div className="hp-outline-actions">
                  <Button
                    icon={arrowUpIcon}
                    design="Transparent"
                    disabled={idx === 0}
                    tooltip="Move section up"
                    accessibleName="Move section up"
                    onClick={() => moveSection(section.id, 'up')}
                  />
                  <Button
                    icon={arrowDownIcon}
                    design="Transparent"
                    disabled={idx === present.sections.length - 1}
                    tooltip="Move section down"
                    accessibleName="Move section down"
                    onClick={() => moveSection(section.id, 'down')}
                  />
                  <Button
                    icon={section.visible ? showIcon : hideIcon}
                    design="Transparent"
                    tooltip={section.visible ? 'Hide section' : 'Show section'}
                    accessibleName={section.visible ? 'Hide section' : 'Show section'}
                    data-testid={`toggle-vis-${section.id}`}
                    onClick={() => toggleSectionVisibility(section.id)}
                  />
                </div>
              </li>
            );
          })}
        </ul>
      </div>

      <div className="hp-outline-footer">
        <Button
          icon={addIcon}
          design="Default"
          disabled={present.sections.length >= 30}
          data-testid="btn-add-custom-shelf"
          onClick={() => addSection('custom-shelf', selectedSectionId)}
        >
          Add Content Shelf
        </Button>
        <Button
          icon={addIcon}
          design="Transparent"
          disabled={present.sections.length >= 30}
          data-testid="btn-add-announcement"
          onClick={() => addSection('announcement-strip', selectedSectionId)}
        >
          Add Announcement Strip
        </Button>
      </div>
    </aside>
  );
}
