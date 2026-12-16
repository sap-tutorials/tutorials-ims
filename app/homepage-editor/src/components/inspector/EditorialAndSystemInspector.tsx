import { Input } from '@ui5/webcomponents-react/Input';
import { Option } from '@ui5/webcomponents-react/Option';
import { Select } from '@ui5/webcomponents-react/Select';
import { Switch } from '@ui5/webcomponents-react/Switch';
import { TextArea } from '@ui5/webcomponents-react/TextArea';
import {
  VERB_EXTRA_KINDS,
  type EditorialCalloutSection,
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
