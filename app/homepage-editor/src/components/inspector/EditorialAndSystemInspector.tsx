import { Button } from '@ui5/webcomponents-react/Button';
import { Input } from '@ui5/webcomponents-react/Input';
import { Option } from '@ui5/webcomponents-react/Option';
import { Select } from '@ui5/webcomponents-react/Select';
import { Switch } from '@ui5/webcomponents-react/Switch';
import { TextArea } from '@ui5/webcomponents-react/TextArea';
import addIcon from '@ui5/webcomponents-icons/dist/add.js';
import deleteIcon from '@ui5/webcomponents-icons/dist/delete.js';
import {
  VERB_EXTRA_KINDS,
  type EditorialCalloutSection,
  type EditorialQuickLink,
  type LayoutSection,
  type VerbExtraKind,
} from '@tutorials/homepage-layout';
import { useEditorStore } from '../../store/useEditorStore';
import {
  CampaignWindowEditor,
  CharacterCounter,
  PersonaTagsEditor,
  SafeUrlInput,
  ThemeSwatchPicker,
} from './SharedInspectorControls';

type SystemBandSection = Exclude<
  LayoutSection,
  | { type: 'hero-banner' }
  | { type: 'announcement-strip' }
  | { type: 'custom-shelf' }
  | { type: 'verb-canonical-shelf' }
  | { type: 'editorial-callout' }
>;

export function EditorialCalloutInspector({ section }: { section: EditorialCalloutSection }) {
  const updateSection = useEditorStore((s) => s.updateSection);

  const updateEditorial = (
    updater: (sec: EditorialCalloutSection) => EditorialCalloutSection,
    coalesceKey?: string,
  ) => {
    updateSection<EditorialCalloutSection>(
      section.id,
      (sec) => (sec.type === 'editorial-callout' ? updater(sec) : sec),
      coalesceKey ? { coalesceKey } : undefined,
    );
  };

  return (
    <div className="hp-inspector-group" data-testid="editorial-inspector-panel">
      <ThemeSwatchPicker
        value={section.theme}
        onChange={(theme) => updateEditorial((sec) => ({ ...sec, theme }))}
      />

      <div className="hp-field">
        <div className="hp-field__header">
          <span>Heading</span>
          <CharacterCounter length={section.heading.length} max={120} />
        </div>
        <Input
          value={section.heading}
          data-testid="input-editorial-heading"
          onInput={(e) =>
            updateEditorial(
              (sec) => ({ ...sec, heading: e.target.value }),
              `sec:${section.id}:heading`,
            )
          }
        />
      </div>

      <div className="hp-field">
        <div className="hp-field__header">
          <span>Lead Text</span>
          <CharacterCounter length={section.leadText.length} max={600} />
        </div>
        <TextArea
          rows={4}
          value={section.leadText}
          data-testid="input-editorial-lead"
          onInput={(e) =>
            updateEditorial(
              (sec) => ({ ...sec, leadText: e.target.value }),
              `sec:${section.id}:leadText`,
            )
          }
        />
      </div>

      <div className="hp-field">
        <div className="hp-field__header">
          <span>Steps / Pillars Heading (Optional)</span>
          <CharacterCounter length={(section.stepsHeading ?? '').length} max={100} />
        </div>
        <Input
          value={section.stepsHeading ?? ''}
          placeholder="e.g. Recommended workflow"
          data-testid="input-editorial-steps-heading"
          onInput={(e) =>
            updateEditorial(
              (sec) => ({ ...sec, stepsHeading: e.target.value || undefined }),
              `sec:${section.id}:stepsHeading`,
            )
          }
        />
      </div>

      <div className="hp-field">
        <div className="hp-field__header">
          <span>Comparison Table Heading (Optional)</span>
          <CharacterCounter length={(section.comparisonHeading ?? '').length} max={100} />
        </div>
        <Input
          value={section.comparisonHeading ?? ''}
          placeholder="e.g. Choose your path"
          data-testid="input-editorial-comparison-heading"
          onInput={(e) =>
            updateEditorial(
              (sec) => ({ ...sec, comparisonHeading: e.target.value || undefined }),
              `sec:${section.id}:comparisonHeading`,
            )
          }
        />
      </div>

      <fieldset className="hp-fieldset" data-testid="editorial-quicklinks-fieldset">
        <legend className="hp-fieldset__legend">
          Quick Links ({section.quickLinks.length}/20)
        </legend>

        <div className="hp-field">
          <div className="hp-field__header">
            <span>Quick Links Heading (Optional)</span>
            <CharacterCounter length={(section.quickLinksHeading ?? '').length} max={100} />
          </div>
          <Input
            value={section.quickLinksHeading ?? ''}
            placeholder="e.g. Key resources"
            data-testid="input-editorial-quicklinks-heading"
            onInput={(e) =>
              updateEditorial(
                (sec) => ({ ...sec, quickLinksHeading: e.target.value || undefined }),
                `sec:${section.id}:quickLinksHeading`,
              )
            }
          />
        </div>

        {section.quickLinks.length > 0 && (
          <ul className="hp-editorial-quicklinks" data-testid="editorial-quicklinks-list">
            {section.quickLinks.map((ql, idx) => {
              const updateLink = (patch: Partial<EditorialQuickLink>, keySuffix?: string) => {
                updateEditorial(
                  (sec) => {
                    const nextLinks = sec.quickLinks.map((item, i) =>
                      i === idx ? { ...item, ...patch } : item,
                    );
                    return { ...sec, quickLinks: nextLinks };
                  },
                  keySuffix ? `sec:${section.id}:ql:${idx}:${keySuffix}` : undefined,
                );
              };
              return (
                <li
                  key={`ql-${idx}`}
                  className="hp-editorial-quicklink-row"
                  data-testid={`editorial-quicklink-row-${idx}`}
                >
                  <div className="hp-editorial-quicklink-row__header">
                    <span>Link #{idx + 1}</span>
                    <Button
                      icon={deleteIcon}
                      design="Transparent"
                      tooltip="Remove quick link"
                      accessibleName="Remove quick link"
                      data-testid={`editorial-quicklink-remove-${idx}`}
                      onClick={() =>
                        updateEditorial((sec) => ({
                          ...sec,
                          quickLinks: sec.quickLinks.filter((_, i) => i !== idx),
                        }))
                      }
                    />
                  </div>
                  <Input
                    value={ql.groupLabel ?? ''}
                    placeholder="Group label (optional)"
                    data-testid={`editorial-quicklink-group-${idx}`}
                    onInput={(e) =>
                      updateLink({ groupLabel: e.target.value || undefined }, 'group')
                    }
                  />
                  <Input
                    value={ql.label}
                    placeholder="Link label"
                    data-testid={`editorial-quicklink-label-${idx}`}
                    onInput={(e) => updateLink({ label: e.target.value }, 'label')}
                  />
                  <SafeUrlInput
                    label="URL"
                    value={ql.href}
                    testId={`editorial-quicklink-href-${idx}`}
                    onChange={(href) => updateLink({ href }, 'href')}
                  />
                </li>
              );
            })}
          </ul>
        )}

        <Button
          icon={addIcon}
          design="Default"
          disabled={section.quickLinks.length >= 20}
          data-testid="btn-add-editorial-quicklink"
          onClick={() =>
            updateEditorial((sec) =>
              sec.quickLinks.length >= 20
                ? sec
                : {
                    ...sec,
                    quickLinks: [
                      ...sec.quickLinks,
                      { label: 'New Resource', href: '/tutorial-navigator/' },
                    ],
                  },
            )
          }
        >
          Add Quick Link
        </Button>
      </fieldset>

      <div className="hp-field">
        <div className="hp-field__header">
          <span>Footer Note (Optional)</span>
          <CharacterCounter length={(section.footerNote ?? '').length} max={400} />
        </div>
        <TextArea
          rows={2}
          value={section.footerNote ?? ''}
          data-testid="input-editorial-footer"
          onInput={(e) =>
            updateEditorial(
              (sec) => ({ ...sec, footerNote: e.target.value || undefined }),
              `sec:${section.id}:footerNote`,
            )
          }
        />
      </div>

      <PersonaTagsEditor
        personaTags={section.personaTags}
        personaHidden={section.personaHidden}
        onChange={({ personaTags, personaHidden }) =>
          updateEditorial((sec) => ({ ...sec, personaTags, personaHidden }))
        }
      />

      <CampaignWindowEditor
        campaignWindow={section.campaignWindow}
        onChange={(campaignWindow) => updateEditorial((sec) => ({ ...sec, campaignWindow }))}
      />
    </div>
  );
}

export function SystemBandInspector({ section }: { section: SystemBandSection }) {
  const updateSection = useEditorStore((s) => s.updateSection);

  const supportsMaxItems =
    section.type === 'for-you-row' ||
    section.type === 'events-band' ||
    section.type === 'video-band' ||
    section.type === 'featured-topics-carousel' ||
    section.type === 'community-lane' ||
    section.type === 'topic-clusters-band';

  const maxLimit = section.type === 'featured-topics-carousel' ? 20 : 12;
  const supportsViewAll = section.type === 'events-band' || section.type === 'video-band';

  return (
    <div className="hp-inspector-group" data-testid="system-band-inspector-panel">
      <div className="hp-field">
        <div className="hp-field__header">
          <span>Band Heading</span>
          <CharacterCounter length={(section.heading ?? '').length} max={80} />
        </div>
        <Input
          value={section.heading ?? ''}
          placeholder="Default portal heading"
          data-testid="input-system-heading"
          onInput={(e) =>
            updateSection<SystemBandSection>(
              section.id,
              (sec) => ({ ...sec, heading: e.target.value || undefined }),
              { coalesceKey: `sec:${section.id}:heading` },
            )
          }
        />
      </div>

      <div className="hp-field">
        <div className="hp-field__header">
          <span>Band Subtitle</span>
          <CharacterCounter length={(section.subtitle ?? '').length} max={180} />
        </div>
        <TextArea
          rows={2}
          value={section.subtitle ?? ''}
          placeholder="Optional subtitle"
          data-testid="input-system-subtitle"
          onInput={(e) =>
            updateSection<SystemBandSection>(
              section.id,
              (sec) => ({ ...sec, subtitle: e.target.value || undefined }),
              { coalesceKey: `sec:${section.id}:subtitle` },
            )
          }
        />
      </div>

      {supportsMaxItems && (
        <div className="hp-field">
          <div className="hp-field__header">
            <span>Max Items</span>
            <span className="hp-field__counter">1–{maxLimit}</span>
          </div>
          <Input
            type="Number"
            value={section.maxItems !== undefined ? String(section.maxItems) : ''}
            placeholder="Default"
            data-testid="input-system-max-items"
            onInput={(e) => {
              const raw = e.target.value.trim();
              if (!raw) {
                updateSection(section.id, (sec) => {
                  const next = { ...sec } as SystemBandSection & { maxItems?: number };
                  delete next.maxItems;
                  return next;
                });
                return;
              }
              const parsed = Number.parseInt(raw, 10);
              if (!Number.isNaN(parsed)) {
                const clamped = Math.max(1, Math.min(maxLimit, parsed));
                updateSection(section.id, (sec) => ({ ...sec, maxItems: clamped }));
              }
            }}
          />
        </div>
      )}

      {supportsViewAll && (
        <SafeUrlInput
          label="View All Link URL"
          value={section.viewAllHref ?? ''}
          testId="input-system-viewall-href"
          onChange={(val) =>
            updateSection(
              section.id,
              (sec) => ({ ...sec, viewAllHref: val || undefined }),
              { coalesceKey: `sec:${section.id}:viewAllHref` },
            )
          }
        />
      )}

      {section.type === 'directory-footer' && (
        <label className="hp-switch-row">
          <span>Show sign-in lock legend</span>
          <Switch
            checked={section.showLoginLegend}
            data-testid="switch-directory-login-legend"
            onChange={(e) =>
              updateSection(section.id, (sec) =>
                sec.type === 'directory-footer'
                  ? { ...sec, showLoginLegend: Boolean(e.target.checked) }
                  : sec,
              )
            }
          />
        </label>
      )}

      {section.type === 'verb-extra-section' && (
        <div className="hp-field">
          <div className="hp-field__header">
            <span>Verb Extra Band Kind</span>
          </div>
          <Select
            data-testid="select-verb-extra-kind"
            onChange={(e) => {
              const next = e.detail.selectedOption?.dataset.val as VerbExtraKind | undefined;
              if (!next) return;
              updateSection(section.id, (sec) =>
                sec.type === 'verb-extra-section' ? { ...sec, extraKind: next } : sec,
              );
            }}
          >
            {VERB_EXTRA_KINDS.map((k) => (
              <Option key={k} data-val={k} selected={section.extraKind === k}>
                {k}
              </Option>
            ))}
          </Select>
        </div>
      )}

      <PersonaTagsEditor
        personaTags={section.personaTags}
        personaHidden={section.personaHidden}
        onChange={({ personaTags, personaHidden }) =>
          updateSection(section.id, (sec) => ({ ...sec, personaTags, personaHidden }))
        }
      />

      <CampaignWindowEditor
        campaignWindow={section.campaignWindow}
        onChange={(campaignWindow) =>
          updateSection(section.id, (sec) => ({ ...sec, campaignWindow }))
        }
      />
    </div>
  );
}
