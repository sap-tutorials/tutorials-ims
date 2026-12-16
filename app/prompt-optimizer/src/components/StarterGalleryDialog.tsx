import { useState } from 'react';
import { Bar, Button, Dialog, Tag } from '@ui5/webcomponents-react';
import { usePromptOptimizerStore } from '../store/usePromptOptimizerStore';

export function StarterGalleryDialog() {
  const open = usePromptOptimizerStore((s) => s.starterDialogOpen);
  const setOpen = usePromptOptimizerStore((s) => s.setStarterDialogOpen);
  const starters = usePromptOptimizerStore((s) => s.catalog?.starters ?? []);
  const loadStarter = usePromptOptimizerStore((s) => s.loadStarter);
  const [selectedCategory, setSelectedCategory] = useState<string>('All');

  const categories = ['All', ...Array.from(new Set(starters.map((s) => s.category)))];
  const visible =
    selectedCategory === 'All'
      ? starters
      : starters.filter((s) => s.category === selectedCategory);

  return (
    <Dialog
      open={open}
      headerText="Starter Prompt Gallery — Real SAP Developer & Joule Studio Scenarios"
      onClose={() => setOpen(false)}
      style={{ width: 'min(920px, 94vw)' }}
      data-testid="starter-gallery-dialog"
      footer={
        <Bar
          endContent={
            <Button design="Transparent" onClick={() => setOpen(false)}>
              Close
            </Button>
          }
        />
      }
    >
      <div className="po-tabs" style={{ marginTop: 0 }}>
        {categories.map((cat) => (
          <button
            key={cat}
            type="button"
            className={`po-tab-btn${selectedCategory === cat ? ' po-tab-btn--active' : ''}`}
            onClick={() => setSelectedCategory(cat)}
          >
            {cat}
          </button>
        ))}
      </div>

      {visible.length === 0 ? (
        <p className="po-muted">No starter templates loaded yet.</p>
      ) : (
        <div className="po-starter-grid">
          {visible.map((starter) => (
            <div key={starter.id} className="po-starter-card" data-testid={`starter-card-${starter.id}`}>
              <div>
                <div style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap', marginBottom: '0.4rem' }}>
                  <Tag design="Information">{starter.category}</Tag>
                  <Tag design="Neutral">{starter.targetRuntime}</Tag>
                </div>
                <strong style={{ display: 'block', marginBottom: '0.35rem', fontSize: '0.92rem' }}>
                  {starter.title}
                </strong>
                <p className="po-muted" style={{ margin: 0, lineHeight: 1.45 }}>
                  {starter.prompt}
                </p>
                {starter.liveReferences.length > 0 && (
                  <div style={{ marginTop: '0.45rem', display: 'flex', flexWrap: 'wrap', gap: '0.35rem' }}>
                    {starter.liveReferences.map((ref) => (
                      <a
                        key={ref.slug}
                        href={ref.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        style={{ fontSize: '0.76rem', color: 'var(--po-brand)' }}
                      >
                        ↗ {ref.title}
                      </a>
                    ))}
                  </div>
                )}
              </div>

              <div>
                <Button
                  design="Emphasized"
                  onClick={() => loadStarter(starter)}
                  data-testid={`load-starter-${starter.id}`}
                >
                  Use This Starter
                </Button>
              </div>
            </div>
          ))}
        </div>
      )}
    </Dialog>
  );
}
