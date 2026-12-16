import { Button } from '@ui5/webcomponents-react/Button';
import { Input } from '@ui5/webcomponents-react/Input';
import { Option } from '@ui5/webcomponents-react/Option';
import { Select } from '@ui5/webcomponents-react/Select';
import { Switch } from '@ui5/webcomponents-react/Switch';
import { TextArea } from '@ui5/webcomponents-react/TextArea';
import duplicateIcon from '@ui5/webcomponents-icons/dist/duplicate.js';
import deleteIcon from '@ui5/webcomponents-icons/dist/delete.js';
import {
  BLOCK_REGISTRY,
  HERO_PALETTE_LIST,
  HERO_VARIANTS,
  SHELF_VARIANTS,
  SOFT_HERO_HEADLINE_MAX,
  type HeroThemeToken,
  type HeroVariant,
  type ShelfVariant,
} from '@tutorials/homepage-layout';
import { useEditorStore } from '../store/useEditorStore';

export default function PropertyInspectorPane() {
  const present = useEditorStore((s) => s.present);
  const selectedSectionId = useEditorStore((s) => s.selectedSectionId);
  const validation = useEditorStore((s) => s.validation);

  const updateSeoMeta = useEditorStore((s) => s.updateSeoMeta);
  const updateSection = useEditorStore((s) => s.updateSection);
  const duplicateSection = useEditorStore((s) => s.duplicateSection);
  const removeSection = useEditorStore((s) => s.removeSection);

  const selected = present.sections.find((s) => s.id === selectedSectionId) ?? null;

  const sectionDiagnostics = selected
    ? validation.diagnostics.filter((d) => d.sectionId === selected.id)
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
            {selected ? BLOCK_REGISTRY[selected.type]?.label || selected.type : 'Page SEO Settings'}
          </h2>
          <span className="hp-pane-subtitle">
            {selected ? `Block ID: ${selected.id.slice(0, 8)}…` : `Workspace: ${present.pageSlug}`}
          </span>
        </div>
        {selected && (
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
            <label
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                fontSize: '0.82rem',
                fontWeight: 600,
              }}
            >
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

            {selected.type === 'hero-banner' && (
              <>
                <div className="hp-field">
                  <div className="hp-field__header">
                    <span>Hero Variant</span>
                  </div>
                  <Select
                    data-testid="select-hero-variant"
                    onChange={(e) => {
                      const next = e.detail.selectedOption?.dataset.val as HeroVariant | undefined;
                      if (!next) return;
                      updateSection(selected.id, (sec) =>
                        sec.type === 'hero-banner' ? { ...sec, variant: next } : sec,
                      );
                    }}
                  >
                    {HERO_VARIANTS.map((v) => (
                      <Option key={v} data-val={v} selected={selected.variant === v}>
                        {v}
                      </Option>
                    ))}
                  </Select>
                </div>

                <div className="hp-field">
                  <div className="hp-field__header">
                    <span>Headline</span>
                    <span
                      className={[
                        'hp-field__counter',
                        selected.headline.length > 90
                          ? 'hp-field__counter--error'
                          : selected.headline.length > SOFT_HERO_HEADLINE_MAX
                            ? 'hp-field__counter--warn'
                            : '',
                      ]
                        .filter(Boolean)
                        .join(' ')}
                    >
                      {selected.headline.length}/90
                    </span>
                  </div>
                  <Input
                    value={selected.headline}
                    data-testid="input-hero-headline"
                    onInput={(e) =>
                      updateSection(
                        selected.id,
                        (sec) =>
                          sec.type === 'hero-banner'
                            ? { ...sec, headline: e.target.value }
                            : sec,
                        { coalesceKey: `sec:${selected.id}:headline` },
                      )
                    }
                  />
                </div>

                <div className="hp-field">
                  <div className="hp-field__header">
                    <span>Subtitle</span>
                    <span className="hp-field__counter">
                      {(selected.subtitle ?? '').length}/220
                    </span>
                  </div>
                  <TextArea
                    rows={3}
                    value={selected.subtitle ?? ''}
                    data-testid="input-hero-subtitle"
                    onInput={(e) =>
                      updateSection(
                        selected.id,
                        (sec) =>
                          sec.type === 'hero-banner'
                            ? { ...sec, subtitle: e.target.value || undefined }
                            : sec,
                        { coalesceKey: `sec:${selected.id}:subtitle` },
                      )
                    }
                  />
                </div>

                <div className="hp-field">
                  <div className="hp-field__header">
                    <span>Approved SAP / Joule Theme</span>
                  </div>
                  <div className="hp-swatch-grid" data-testid="hero-theme-swatches">
                    {HERO_PALETTE_LIST.map((pal) => (
                      <button
                        key={pal.token}
                        type="button"
                        className={[
                          'hp-swatch-btn',
                          selected.theme === pal.token ? 'hp-swatch-btn--active' : '',
                        ]
                          .filter(Boolean)
                          .join(' ')}
                        data-testid={`swatch-${pal.token}`}
                        onClick={() =>
                          updateSection(selected.id, (sec) =>
                            sec.type === 'hero-banner'
                              ? { ...sec, theme: pal.token as HeroThemeToken }
                              : sec,
                          )
                        }
                      >
                        <span
                          className="hp-swatch-preview"
                          style={{ background: pal.swatchCss }}
                        />
                        <span className="hp-swatch-label">{pal.label}</span>
                      </button>
                    ))}
                  </div>
                </div>
              </>
            )}

            {selected.type === 'announcement-strip' && (
              <>
                <div className="hp-field">
                  <div className="hp-field__header">
                    <span>Message</span>
                    <span className="hp-field__counter">{selected.message.length}/160</span>
                  </div>
                  <TextArea
                    rows={3}
                    value={selected.message}
                    data-testid="input-announcement-message"
                    onInput={(e) =>
                      updateSection(
                        selected.id,
                        (sec) =>
                          sec.type === 'announcement-strip'
                            ? { ...sec, message: e.target.value }
                            : sec,
                        { coalesceKey: `sec:${selected.id}:message` },
                      )
                    }
                  />
                </div>

                <div className="hp-field">
                  <div className="hp-field__header">
                    <span>Approved Theme</span>
                  </div>
                  <div className="hp-swatch-grid">
                    {HERO_PALETTE_LIST.map((pal) => (
                      <button
                        key={pal.token}
                        type="button"
                        className={[
                          'hp-swatch-btn',
                          selected.theme === pal.token ? 'hp-swatch-btn--active' : '',
                        ]
                          .filter(Boolean)
                          .join(' ')}
                        onClick={() =>
                          updateSection(selected.id, (sec) =>
                            sec.type === 'announcement-strip'
                              ? { ...sec, theme: pal.token as HeroThemeToken }
                              : sec,
                          )
                        }
                      >
                        <span
                          className="hp-swatch-preview"
                          style={{ background: pal.swatchCss }}
                        />
                        <span className="hp-swatch-label">{pal.label}</span>
                      </button>
                    ))}
                  </div>
                </div>
              </>
            )}

            {(selected.type === 'custom-shelf' || selected.type === 'verb-canonical-shelf') && (
              <>
                <div className="hp-field">
                  <div className="hp-field__header">
                    <span>Shelf Visual Variant</span>
                  </div>
                  <Select
                    data-testid="select-shelf-variant"
                    onChange={(e) => {
                      const next = e.detail.selectedOption?.dataset.val as ShelfVariant | undefined;
                      if (!next) return;
                      updateSection(selected.id, (sec) =>
                        sec.type === 'custom-shelf' || sec.type === 'verb-canonical-shelf'
                          ? { ...sec, variant: next }
                          : sec,
                      );
                    }}
                  >
                    {SHELF_VARIANTS.map((v) => (
                      <Option key={v} data-val={v} selected={selected.variant === v}>
                        {v}
                      </Option>
                    ))}
                  </Select>
                </div>

                {selected.type === 'custom-shelf' && (
                  <div className="hp-field">
                    <div className="hp-field__header">
                      <span>Shelf Title</span>
                      <span className="hp-field__counter">{selected.title.length}/80</span>
                    </div>
                    <Input
                      value={selected.title}
                      data-testid="input-shelf-title"
                      onInput={(e) =>
                        updateSection(
                          selected.id,
                          (sec) =>
                            sec.type === 'custom-shelf'
                              ? { ...sec, title: e.target.value }
                              : sec,
                          { coalesceKey: `sec:${selected.id}:title` },
                        )
                      }
                    />
                  </div>
                )}
              </>
            )}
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
