import { Button } from '@ui5/webcomponents-react/Button';
import { Dialog } from '@ui5/webcomponents-react/Dialog';
import { Tag } from '@ui5/webcomponents-react/Tag';
import addIcon from '@ui5/webcomponents-icons/dist/add.js';
import {
  getAllowedBlocksForPage,
  type BlockRegistryEntry,
  type LayoutSection,
} from '@tutorials/homepage-layout';
import { useEditorStore } from '../store/useEditorStore';

export interface AddSectionDialogProps {
  open: boolean;
  onClose: () => void;
}

export default function AddSectionDialog({ open, onClose }: AddSectionDialogProps) {
  const activePageSlug = useEditorStore((s) => s.activePageSlug);
  const present = useEditorStore((s) => s.present);
  const selectedSectionId = useEditorStore((s) => s.selectedSectionId);
  const addSection = useEditorStore((s) => s.addSection);

  if (!open) return null;

  const allowed = getAllowedBlocksForPage(activePageSlug);
  const merchandising = allowed.filter((b) => b.category === 'merchandising');
  const systemBands = allowed.filter((b) => b.category === 'system');
  const atCap = present.sections.length >= 30;
  const existingTypes = new Set(present.sections.map((s) => s.type));

  const handleInsert = (type: LayoutSection['type']) => {
    addSection(type, selectedSectionId);
    onClose();
  };

  const renderGroup = (title: string, entries: BlockRegistryEntry[], testId: string) => {
    if (entries.length === 0) return null;
    return (
      <section className="hp-catalog-group" data-testid={testId}>
        <h3 className="hp-catalog-group__title">{title}</h3>
        <div className="hp-catalog-grid">
          {entries.map((entry) => {
            const alreadyAdded = entry.singleton && existingTypes.has(entry.type);
            const disabled = alreadyAdded || atCap;
            return (
              <div
                key={entry.type}
                className={[
                  'hp-catalog-card',
                  disabled ? 'hp-catalog-card--disabled' : '',
                ]
                  .filter(Boolean)
                  .join(' ')}
                data-testid={`catalog-block-${entry.type}`}
              >
                <div className="hp-catalog-card__header">
                  <strong className="hp-catalog-card__title">{entry.label}</strong>
                  <div className="hp-catalog-card__badges">
                    {alreadyAdded && (
                      <Tag colorScheme="10" data-testid={`catalog-already-added-${entry.type}`}>
                        Already added
                      </Tag>
                    )}
                    {!alreadyAdded && entry.singleton && <Tag colorScheme="5">Singleton</Tag>}
                  </div>
                </div>
                <p className="hp-catalog-card__desc">{entry.description}</p>
                <Button
                  icon={addIcon}
                  design={entry.category === 'merchandising' ? 'Emphasized' : 'Default'}
                  disabled={disabled}
                  data-testid={`catalog-insert-${entry.type}`}
                  onClick={() => handleInsert(entry.type)}
                >
                  {alreadyAdded ? 'Already added' : 'Insert Section'}
                </Button>
              </div>
            );
          })}
        </div>
      </section>
    );
  };

  return (
    <Dialog
      open={open}
      headerText="Add Section or Content Shelf"
      className="hp-add-section-dialog"
      data-testid="add-section-dialog"
      onClose={onClose}
      footer={
        <div className="hp-dialog-footer">
          <span className="hp-pane-subtitle">
            {present.sections.length} / 30 blocks on {activePageSlug}
          </span>
          <Button design="Transparent" data-testid="btn-close-add-section" onClick={onClose}>
            Close
          </Button>
        </div>
      }
    >
      <div className="hp-catalog-body">
        {renderGroup('Merchandising Sections', merchandising, 'catalog-group-merchandising')}
        {renderGroup('Portal System Bands', systemBands, 'catalog-group-system')}
      </div>
    </Dialog>
  );
}
