import {
  BLOCK_REGISTRY,
  getHeroPalette,
  PAGE_WORKSPACE_BY_SLUG,
  type LayoutSection,
} from '@tutorials/homepage-layout';
import {
  useEditorStore,
  VIEWPORT_WIDTHS,
} from '../store/useEditorStore';

function renderBlockPreviewBody(section: LayoutSection) {
  switch (section.type) {
    case 'hero-banner':
      return (
        <>
          {section.badgeText && (
            <div style={{ fontSize: '0.7rem', fontWeight: 700, marginBottom: '0.25rem' }}>
              {section.badgeText}
            </div>
          )}
          <h3 className="hp-stage-block__title" style={{ fontSize: '1.35rem' }}>
            {section.headline}
          </h3>
          {section.subtitle && <p className="hp-stage-block__desc">{section.subtitle}</p>}
        </>
      );
    case 'announcement-strip':
      return (
        <>
          <h3 className="hp-stage-block__title" style={{ fontSize: '0.92rem' }}>
            {section.badgeText ? `[${section.badgeText}] ` : ''}
            {section.message}
          </h3>
          <p className="hp-stage-block__desc">
            Source: {section.liveStatusSource}
            {section.ctaLabel ? ` · CTA: ${section.ctaLabel}` : ''}
          </p>
        </>
      );
    case 'custom-shelf':
      return (
        <>
          <h3 className="hp-stage-block__title">{section.title}</h3>
          {section.subtitle && <p className="hp-stage-block__desc">{section.subtitle}</p>}
          <p className="hp-stage-block__desc" style={{ marginTop: '0.35rem', fontSize: '0.75rem' }}>
            Variant: <strong>{section.variant}</strong> · Mode: <strong>{section.dataMode}</strong> ·{' '}
            {section.dataMode === 'manual'
              ? `${section.manualItems.length} pinned item(s)`
              : `Dynamic KG rule (limit ${section.dynamicRule?.limit ?? 6})`}
          </p>
        </>
      );
    case 'verb-canonical-shelf': {
      const activeCount = section.items.filter((i) => i.isActive !== false).length;
      return (
        <>
          <h3 className="hp-stage-block__title">
            {section.titleOverride || section.shelfKey.replace('_', ' ')}
          </h3>
          <p className="hp-stage-block__desc">
            Canonical Shelf ({section.shelfKey}) · Variant: <strong>{section.variant}</strong> ·{' '}
            {activeCount} active link(s)
          </p>
        </>
      );
    }
    case 'editorial-callout':
      return (
        <>
          <h3 className="hp-stage-block__title">{section.heading}</h3>
          <p className="hp-stage-block__desc">{section.leadText}</p>
          <p className="hp-stage-block__desc" style={{ marginTop: '0.35rem', fontSize: '0.75rem' }}>
            {section.stepsOrPillars.length} phases · {section.comparisonRows.length} path comparisons ·{' '}
            {section.quickLinks.length} quick links
          </p>
        </>
      );
    case 'verb-extra-section':
      return (
        <>
          <h3 className="hp-stage-block__title">
            {section.heading || `Verb Extra Band (${section.extraKind})`}
          </h3>
          <p className="hp-stage-block__desc">
            Native portal extra section rendered for this verb hub.
          </p>
        </>
      );
    default:
      return (
        <>
          <h3 className="hp-stage-block__title">
            {section.heading || BLOCK_REGISTRY[section.type]?.label || section.type}
          </h3>
          <p className="hp-stage-block__desc">
            {BLOCK_REGISTRY[section.type]?.description}
          </p>
        </>
      );
  }
}

export default function CanvasStagePane() {
  const present = useEditorStore((s) => s.present);
  const selectedSectionId = useEditorStore((s) => s.selectedSectionId);
  const viewport = useEditorStore((s) => s.viewport);
  const canvasTheme = useEditorStore((s) => s.canvasTheme);
  const canvasMode = useEditorStore((s) => s.canvasMode);
  const selectSection = useEditorStore((s) => s.selectSection);

  const wsMeta = PAGE_WORKSPACE_BY_SLUG[present.pageSlug];
  const widthPx = VIEWPORT_WIDTHS[viewport];

  return (
    <main className="hp-pane-canvas" aria-label="WYSIWYG preview canvas" data-testid="pane-canvas">
      <div className="hp-stage-meta-bar">
        <span>
          <strong>{wsMeta.label}</strong> ({wsMeta.route}) · Key: <code>{wsMeta.pageKey}</code>
        </span>
        <span data-testid="canvas-viewport-indicator">
          {viewport} · {widthPx}px · {canvasTheme} · {canvasMode}
        </span>
      </div>

      <div className="hp-stage-scroll">
        <div
          className="hp-stage-viewport"
          data-testid="canvas-viewport-frame"
          data-viewport={viewport}
          data-canvas-theme={canvasTheme}
          data-canvas-mode={canvasMode}
          style={{ maxWidth: `${widthPx}px` }}
        >
          <div className="hp-stage-blocks">
            {present.sections.map((section) => {
              const isSelected = section.id === selectedSectionId;
              const meta = BLOCK_REGISTRY[section.type];
              const isThemed =
                section.type === 'hero-banner' ||
                section.type === 'announcement-strip' ||
                section.type === 'editorial-callout';
              const palette = isThemed ? getHeroPalette(section.theme) : null;

              const inlineStyle = palette
                ? {
                    background:
                      canvasTheme === 'dark'
                        ? palette.darkBackground
                        : palette.lightBackground,
                    color:
                      canvasTheme === 'dark'
                        ? palette.darkTextColor
                        : palette.lightTextColor,
                  }
                : undefined;

              return (
                <section
                  key={section.id}
                  className={[
                    'hp-stage-block',
                    !palette ? 'hp-stage-block--surface' : '',
                    isSelected ? 'hp-stage-block--selected' : '',
                    !section.visible ? 'hp-stage-block--hidden' : '',
                  ]
                    .filter(Boolean)
                    .join(' ')}
                  style={inlineStyle}
                  data-testid={`canvas-block-${section.id}`}
                  data-section-type={section.type}
                  onClick={() => selectSection(section.id)}
                >
                  <div className="hp-stage-block__chip">
                    <span>{meta?.label || section.type}</span>
                    {!section.visible && <span>· HIDDEN</span>}
                  </div>
                  {renderBlockPreviewBody(section)}
                </section>
              );
            })}
          </div>
        </div>
      </div>
    </main>
  );
}
