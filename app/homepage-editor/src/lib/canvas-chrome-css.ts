// Editor-only canvas overlay styles injected into the same-origin preview iframe.
// Never ships to anonymous public visitors on developers.sap.com.

export const CANVAS_CHROME_CSS = `
*, *::before, *::after {
  box-sizing: border-box;
}

html, body {
  margin: 0;
  padding: 0;
  min-height: 100%;
  font-family: var(--sapFontFamily, '72', '72full', Arial, Helvetica, sans-serif);
  background: var(--sapBackgroundColor, #f5f6f7);
  color: var(--sapTextColor, #1d2d3e);
}

#hp-canvas-root {
  min-height: 100vh;
}

/* Reserve top clearance in Interactive WYSIWYG mode so the first block's
   floating .hp-chrome-chip (-0.75rem) and .hp-chrome-toolbar (-0.95rem)
   are never clipped at the top edge of the preview iframe. */
.hp-canvas-wysiwyg {
  padding-top: 2.75rem;
}

/* Block Chrome Overlay */
.hp-chrome-wrapper {
  position: relative;
  border-radius: 12px;
  outline: 2px solid transparent;
  outline-offset: 4px;
  transition: outline-color 120ms ease, opacity 120ms ease;
}

.hp-chrome-wrapper:hover {
  outline-color: var(--sapBrandColor, #0070f2);
}

.hp-chrome-wrapper--selected {
  outline-color: var(--sapBrandColor, #0070f2);
  box-shadow: 0 0 0 4px rgba(0, 112, 242, 0.16);
}

.hp-chrome-wrapper--hidden {
  opacity: 0.45;
  outline-style: dashed;
  outline-color: var(--sapContent_LabelColor, #556b82);
}

.hp-chrome-chip {
  position: absolute;
  top: -0.75rem;
  left: 0.75rem;
  z-index: 20;
  display: inline-flex;
  align-items: center;
  gap: 0.35rem;
  padding: 0.15rem 0.55rem;
  border-radius: 999px;
  font-size: 0.68rem;
  font-weight: 700;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  background: var(--sapBrandColor, #0070f2);
  color: #ffffff;
  opacity: 0;
  pointer-events: none;
  transition: opacity 120ms ease;
  box-shadow: 0 2px 6px rgba(0, 0, 0, 0.18);
}

.hp-chrome-wrapper:hover > .hp-chrome-chip,
.hp-chrome-wrapper--selected > .hp-chrome-chip,
.hp-chrome-wrapper--hidden > .hp-chrome-chip {
  opacity: 1;
}

.hp-chrome-toolbar {
  position: absolute;
  top: -0.95rem;
  right: 0.75rem;
  z-index: 25;
  display: inline-flex;
  align-items: center;
  gap: 0.25rem;
  padding: 0.2rem 0.35rem;
  border-radius: 8px;
  background: var(--sapTile_Background, #ffffff);
  color: var(--sapTextColor, #1d2d3e);
  border: 1px solid var(--sapBrandColor, #0070f2);
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.16);
}

.hp-chrome-btn {
  appearance: none;
  border: 1px solid transparent;
  background: transparent;
  color: inherit;
  font-family: inherit;
  font-size: 0.72rem;
  font-weight: 600;
  padding: 0.2rem 0.45rem;
  border-radius: 5px;
  cursor: pointer;
  line-height: 1.2;
  white-space: nowrap;
}

.hp-chrome-btn:hover:not(:disabled) {
  background: rgba(0, 112, 242, 0.12);
  color: var(--sapBrandColor, #0070f2);
}

.hp-chrome-btn:disabled {
  opacity: 0.38;
  cursor: not-allowed;
}

.hp-chrome-btn--danger:hover:not(:disabled) {
  background: rgba(187, 0, 0, 0.12);
  color: #bb0000;
}

/* Selected card highlight & sortable drag handle inside shelves */
.hp-card--sortable {
  position: relative;
}

.hp-card--dragging {
  opacity: 0.55;
  z-index: 30;
}

.hp-card-drag-handle {
  position: absolute;
  top: 0.35rem;
  right: 0.35rem;
  z-index: 15;
  appearance: none;
  border: 1px solid rgba(0, 112, 242, 0.35);
  border-radius: 5px;
  background: var(--sapTile_Background, rgba(255, 255, 255, 0.92));
  color: var(--sapBrandColor, #0070f2);
  font-size: 0.72rem;
  line-height: 1;
  padding: 0.2rem 0.32rem;
  cursor: grab;
  opacity: 0;
  transition: opacity 120ms ease, background-color 120ms ease;
}

.hp-card--sortable:hover > .hp-card-drag-handle,
.hp-card--selected > .hp-card-drag-handle,
.hp-card-drag-handle:focus-visible {
  opacity: 1;
}

.hp-card-drag-handle:active {
  cursor: grabbing;
}

.hp-card--selected > .hp-card__link {
  border-color: var(--sapBrandColor, #0070f2);
  box-shadow: 0 0 0 3px rgba(0, 112, 242, 0.24);
}

/* Inline Plain-Text Editable affordance */
.hp-inline-editable {
  cursor: text;
  border-radius: 4px;
  transition: outline-color 100ms ease, background-color 100ms ease;
}

.hp-inline-editable:hover {
  outline: 1px dashed rgba(0, 112, 242, 0.55);
  outline-offset: 2px;
}

.hp-inline-editable:focus {
  outline: 2px solid var(--sapBrandColor, #0070f2);
  outline-offset: 2px;
  background: rgba(0, 112, 242, 0.08);
}

/* Compact spacing inside iframe for system band placeholders so the full page is easy to inspect */
.hp-canvas-wysiwyg [data-island="videos"] {
  min-height: 120px;
}
.hp-canvas-wysiwyg [data-island="community"] {
  min-height: 110px;
}
.hp-canvas-wysiwyg .hp-featured-carousel__viewport {
  min-height: 8rem;
}

.hp-system-band-hint {
  margin-top: 0.5rem;
  font-size: 0.78rem;
  color: var(--sapContent_LabelColor, #556b82);
  font-style: italic;
}
`;
