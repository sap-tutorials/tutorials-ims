import type { MouseEvent, ReactNode } from 'react';
import { BLOCK_REGISTRY, type LayoutSection } from '@tutorials/homepage-layout';

export interface BlockChromeOverlayProps {
  section: LayoutSection;
  index: number;
  totalCount: number;
  isSelected: boolean;
  onSelect: (sectionId: string) => void;
  onMoveUp: (sectionId: string) => void;
  onMoveDown: (sectionId: string) => void;
  onDuplicate: (sectionId: string) => void;
  onToggleVisibility: (sectionId: string) => void;
  onDelete: (sectionId: string) => void;
  children: ReactNode;
}

export default function BlockChromeOverlay({
  section,
  index,
  totalCount,
  isSelected,
  onSelect,
  onMoveUp,
  onMoveDown,
  onDuplicate,
  onToggleVisibility,
  onDelete,
  children,
}: BlockChromeOverlayProps) {
  const reg = BLOCK_REGISTRY[section.type];
  const isSingleton = Boolean(reg?.singleton);
  const canMoveUp = index > 0;
  const canMoveDown = index < totalCount - 1;
  const canDuplicate = !isSingleton && totalCount < 30;
  const canDelete = totalCount > 1;

  const stopAndRun = (fn: () => void) => (e: MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    e.preventDefault();
    fn();
  };

  return (
    <div
      className={[
        'hp-chrome-wrapper',
        isSelected ? 'hp-chrome-wrapper--selected' : '',
        !section.visible ? 'hp-chrome-wrapper--hidden' : '',
      ]
        .filter(Boolean)
        .join(' ')}
      data-testid={`canvas-block-${section.id}`}
      data-chrome-section-id={section.id}
      data-chrome-selected={isSelected ? 'true' : 'false'}
      onClick={(e) => {
        // Select this block unless a card click already selected a slot inside it
        if (!e.defaultPrevented) {
          onSelect(section.id);
        }
      }}
    >
      <div className="hp-chrome-chip" data-testid={`chrome-chip-${section.id}`}>
        <span>{reg?.label || section.type}</span>
        {!section.visible && <span>· HIDDEN</span>}
      </div>

      {isSelected && (
        <div
          className="hp-chrome-toolbar"
          role="toolbar"
          aria-label={`Actions for ${reg?.label || section.type}`}
          data-testid="block-chrome-toolbar"
          onClick={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            className="hp-chrome-btn"
            disabled={!canMoveUp}
            title="Move section up"
            aria-label="Move Up"
            data-testid="chrome-move-up"
            onClick={stopAndRun(() => onMoveUp(section.id))}
          >
            ↑ Up
          </button>
          <button
            type="button"
            className="hp-chrome-btn"
            disabled={!canMoveDown}
            title="Move section down"
            aria-label="Move Down"
            data-testid="chrome-move-down"
            onClick={stopAndRun(() => onMoveDown(section.id))}
          >
            ↓ Down
          </button>
          <button
            type="button"
            className="hp-chrome-btn"
            disabled={!canDuplicate}
            title={
              isSingleton
                ? 'Singleton system band cannot be duplicated'
                : totalCount >= 30
                  ? 'Maximum 30 sections per workspace'
                  : 'Duplicate section'
            }
            aria-label="Duplicate"
            data-testid="chrome-duplicate"
            onClick={stopAndRun(() => onDuplicate(section.id))}
          >
            Duplicate
          </button>
          <button
            type="button"
            className="hp-chrome-btn"
            title={section.visible ? 'Hide section on live page' : 'Show section on live page'}
            aria-label={section.visible ? 'Hide' : 'Show'}
            data-testid="chrome-toggle-visibility"
            onClick={stopAndRun(() => onToggleVisibility(section.id))}
          >
            {section.visible ? 'Hide' : 'Show'}
          </button>
          <button
            type="button"
            className="hp-chrome-btn hp-chrome-btn--danger"
            disabled={!canDelete}
            title={
              canDelete ? 'Delete section' : 'Workspace must keep at least one section'
            }
            aria-label="Delete"
            data-testid="chrome-delete"
            onClick={stopAndRun(() => onDelete(section.id))}
          >
            Delete
          </button>
        </div>
      )}

      {children}
    </div>
  );
}
